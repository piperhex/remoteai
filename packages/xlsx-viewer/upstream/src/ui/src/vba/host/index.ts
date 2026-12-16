// The browser side of running macros (`ooxml-ui/vba/host`): a sandboxed frame that starts the macro
// Worker and the channel `VbaRunner` (`ooxml-core/vba/run`) drives it through. Nothing here is
// wired into a product; a product creates a runner with `start: () => createVbaSandboxChannel()`.
export {
	VBA_SANDBOX_POLICY,
	VBA_SANDBOX_SCRIPT,
	VBA_SANDBOX_SCRIPT_HASH,
	VBA_SANDBOX_START,
	vbaSandboxDocument,
} from './bootstrap';
export { createVbaSandboxChannel, type VbaSandboxOptions } from './sandbox';
