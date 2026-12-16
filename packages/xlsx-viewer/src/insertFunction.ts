import { editBridge, insertFunctionCall, noteFunctionUse, type EditorContext } from 'ooxml-core/xlsx/ui';

/** Keep the current formula when inserting a nested function. A plain cell edit must validate first. */
export function applyFunction(ctx: EditorContext, name: string, args: string) {
  if (ctx.readOnly() || !ctx.session()) return false;
  const bridge = editBridge(ctx);
  const draft = bridge.state();
  if (draft.editing && draft.text.startsWith('=')) {
    const at = Math.min(draft.text.length, Math.max(1, draft.caret));
    const call = args ? name + '(' + args + ')' : name + '(';
    const text = draft.text.slice(0, at) + call + draft.text.slice(at);
    bridge.update(text, at + call.length, 'bar');
    // The dialog changed the text outside both inputs. Also notify the originating formula bar.
    bridge.set({}, 'grid');
    noteFunctionUse(name);
    return true;
  }
  if (draft.editing && !bridge.commit('none')) return false;
  insertFunctionCall(ctx, name, args || undefined);
  return true;
}
