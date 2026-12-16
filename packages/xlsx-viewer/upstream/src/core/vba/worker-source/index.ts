// The macro Worker as the text of one classic script (`ooxml-core/vba/worker-source`): a sandbox
// that may load nothing from the network makes its Worker from this text (a `blob:` URL), which
// is what `ooxml-ui/vba/host` does. The build replaces `./bundled` with the bundled
// `ooxml-core/vba/worker`; from source (tests, a development server) the text is not available.
import { bundledWorkerSource } from './bundled';

/** The Worker script, or undefined when this module was not built (source use). */
export const VBA_WORKER_SOURCE: string | undefined = bundledWorkerSource;
