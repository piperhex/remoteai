const models = ['gpt-5.4', 'gpt-5.4-mini', 'gpt-5.2'];
let model = models[0];
let revision = 1;

function snapshot() {
  return { revision: String(revision), content: `model = "${model}"\n`, values: { model }, error: null };
}

/** The test only edits the model. Reject out-of-scope destinations and stale/invalid writes. */
export function demoGuiConfig(input: Record<string, unknown>) {
  if ('homeId' in input) throw new Error('Remote configuration cannot choose a home');
  if (input.operation === 'guiCodexConfigRead') return snapshot();
  if (input.operation === 'guiCodexConfigModels') return models;
  const parsed = /^model = "([^"]+)"\s*$/.exec(String(input.content));
  if (input.operation === 'guiCodexConfigValidate') {
    return parsed ? null : { message: 'Invalid TOML', line: 1, column: 9 };
  }
  if (input.expectedRevision !== String(revision)) throw new Error('Stale config revision');
  if (input.operation === 'guiCodexConfigPatch' && JSON.stringify(input.path) === '["model"]') {
    model = String(input.value);
  } else if (input.operation === 'guiCodexConfigSave' && parsed) {
    model = parsed[1];
  } else throw new Error('Unexpected configuration write');
  revision++;
  return snapshot();
}

const localCommands = new Map([
  ['read_codex_config_document', 'guiCodexConfigRead'],
  ['read_admin_model_names', 'guiCodexConfigModels'],
  ['validate_codex_config_document', 'guiCodexConfigValidate'],
  ['save_codex_config_document', 'guiCodexConfigSave'],
  ['patch_codex_config_document', 'guiCodexConfigPatch'],
]);

export function localGuiConfig(command: string, args: Record<string, unknown>) {
  const operation = localCommands.get(command);
  if (!operation) return undefined;
  if (operation !== 'guiCodexConfigModels' && operation !== 'guiCodexConfigValidate' && args.homeId !== 'codex-gui') {
    throw new Error('Expected the built-in home');
  }
  return { value: demoGuiConfig({ operation, content: args.content, ...args.request as object }) };
}
