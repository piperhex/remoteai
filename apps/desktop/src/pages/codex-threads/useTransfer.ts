import { useSelectedCodexHome } from "../../components/CodexHomeScope";
import { useEffect, useState } from "react";
import { releaseBrowserFileSelection } from "../../api/browserFileSelections";
import type { Dispatch, SetStateAction } from "react";
import {
  chooseCodexThreadPackage,
  importCodexThreads,
  previewCodexThreadExport,
  previewCodexThreadImport,
  saveCodexThreadPackage,
} from "../../api/backend";
import type { CodexThreadBundlePreview } from "../../types";
import type { ThreadCopy } from "@remoteai/i18n/copy/desktop/threads";

interface TransferOptions {
  selected: Set<string>;
  text: ThreadCopy;
  notify: (message: string) => void;
  reportError: (error: unknown) => void;
  refresh: () => Promise<void>;
  setBusy: Dispatch<SetStateAction<boolean>>;
}

export function useTransfer(options: TransferOptions) {
  const homeId = useSelectedCodexHome();
  const { selected, text, notify, reportError, refresh, setBusy } = options;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"export" | "import">("export");
  const [preview, setPreview] = useState<CodexThreadBundlePreview | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [bundleSelected, setBundleSelected] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!open) releaseBrowserFileSelection(path);
    return () => releaseBrowserFileSelection(path);
  }, [open, path]);

  const openExport = async () => {
    if (!selected.size) {
      notify(text.pickOne);
      return;
    }
    setBusy(true);
    try {
      const nextPreview = await previewCodexThreadExport([...selected], homeId);
      setMode("export");
      setPreview(nextPreview);
      setBundleSelected(new Set(nextPreview.items.map((item) => item.sessionId)));
      setPath(null);
      setOpen(true);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const openImport = async () => {
    setBusy(true);
    let selectedPath: string | null = null;
    try {
      const nextPath = await chooseCodexThreadPackage();
      if (!nextPath) return;
      selectedPath = nextPath;
      const nextPreview = await previewCodexThreadImport(nextPath, homeId);
      setMode("import");
      setPreview(nextPreview);
      setBundleSelected(new Set(
        nextPreview.items.filter((item) => item.status === "ready").map((item) => item.sessionId),
      ));
      setPath(nextPath);
      setOpen(true);
    } catch (error) {
      releaseBrowserFileSelection(selectedPath);
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  const commit = async () => {
    if (!bundleSelected.size) {
      notify(text.pickOne);
      return;
    }
    setBusy(true);
    try {
      const result = mode === "export"
        ? await saveCodexThreadPackage([...bundleSelected], homeId)
        : path ? await importCodexThreads(path, [...bundleSelected], homeId) : null;
      if (!result) return;
      notify(result.message);
      setOpen(false);
      await refresh();
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };

  return {
    open, setOpen, mode, preview, selected: bundleSelected, setSelected: setBundleSelected,
    openExport, openImport, commit,
  };
}
