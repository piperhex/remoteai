/**
 * Starts a macro Worker inside a sandboxed frame and returns the channel `VbaRunner` drives
 * (`ooxml-core/vba/run`). The frame is hidden, has an opaque origin and a policy that refuses
 * every network request; the Worker it makes runs `ooxml-core/vba/worker`. The page talks to the
 * Worker over a MessagePort it created, so nothing else in the frame can speak for it. Stopping
 * the channel removes the frame, which ends the Worker at once, whatever it is doing.
 */
import type { VbaPageMessage, VbaWorkerChannel } from 'ooxml-core/vba/run';
import { VBA_SANDBOX_START, vbaSandboxDocument } from './bootstrap';

export interface VbaSandboxOptions {
	/**
	 * The Worker script (`VBA_WORKER_SOURCE` of `ooxml-core/vba/worker-source`), or a function that
	 * loads it. By default that entry is imported on first use.
	 */
	readonly workerSource?: string | (() => string | Promise<string>);
	/** Where the hidden frame goes (the document's body by default). */
	readonly container?: HTMLElement;
	/** How long the frame may take to load, in milliseconds (10 s). */
	readonly loadTimeoutMillis?: number;
}

async function workerSource(option: VbaSandboxOptions['workerSource']): Promise<string> {
	if (typeof option === 'string') return option;
	if (option) return option();
	const { VBA_WORKER_SOURCE } = await import('ooxml-core/vba/worker-source');
	if (!VBA_WORKER_SOURCE)
		throw new Error(
			'The macro Worker script is only in the built ooxml-core/vba/worker-source entry; pass workerSource when running from source.',
		);
	return VBA_WORKER_SOURCE;
}

function loaded(frame: HTMLIFrameElement, timeout: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			frame.removeEventListener('load', done);
			reject(new Error('The macro sandbox did not load.'));
		}, timeout);
		const done = (): void => {
			clearTimeout(timer);
			resolve();
		};
		frame.addEventListener('load', done, { once: true });
	});
}

/** Makes the sandbox frame and its Worker; the Worker announces itself on the channel. */
export async function createVbaSandboxChannel(
	options: VbaSandboxOptions = {},
): Promise<VbaWorkerChannel> {
	const source = await workerSource(options.workerSource);
	const container = options.container ?? document.body;
	const frame = container.ownerDocument.createElement('iframe');
	frame.setAttribute('sandbox', 'allow-scripts');
	frame.setAttribute('aria-hidden', 'true');
	frame.setAttribute('tabindex', '-1');
	frame.setAttribute('title', 'Macro sandbox');
	frame.setAttribute('referrerpolicy', 'no-referrer');
	frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
	frame.srcdoc = vbaSandboxDocument();
	const ready = loaded(frame, options.loadTimeoutMillis ?? 10_000);
	container.append(frame);
	try {
		await ready;
	} catch (error) {
		frame.remove();
		throw error;
	}
	const target = frame.contentWindow;
	if (!target) {
		frame.remove();
		throw new Error('The macro sandbox has no window.');
	}
	const work = new MessageChannel();
	const control = new MessageChannel();
	// The frame's origin is opaque, so no origin can be named; the ports carry the conversation.
	// oxlint-disable-next-line security/no-wildcard-post-message -- an opaque srcdoc frame made just above holds our own document (sandboxed without allow-top-navigation, nothing else can navigate it); the message carries the public Worker script and the ports, no document data
	target.postMessage({ type: VBA_SANDBOX_START, source }, '*', [work.port2, control.port2]);
	let stopped = false;
	return {
		postMessage(message: VbaPageMessage) {
			if (!stopped) work.port1.postMessage(message);
		},
		onMessage(listener) {
			const onWork = (event: MessageEvent): void => listener(event.data);
			const onControl = (event: MessageEvent): void => {
				const data = event.data as { type?: unknown; message?: unknown } | null;
				if (data?.type !== 'error') return;
				const message = typeof data.message === 'string' ? data.message.slice(0, 1024) : '';
				listener({ type: 'fault', message: message || 'The macro Worker failed.' });
			};
			work.port1.addEventListener('message', onWork);
			control.port1.addEventListener('message', onControl);
			work.port1.start();
			control.port1.start();
			return () => {
				work.port1.removeEventListener('message', onWork);
				control.port1.removeEventListener('message', onControl);
			};
		},
		terminate() {
			if (stopped) return;
			stopped = true;
			work.port1.close();
			control.port1.close();
			frame.remove();
		},
	};
}
