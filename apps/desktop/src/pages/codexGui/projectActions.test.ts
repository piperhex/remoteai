// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { guiApi } from "../../../../../shared/conversation/api";
import { GuiController } from "./controller";
import { conversation } from "../../../../../shared/conversation/events";
import { initialState } from "./preferences";
import { GuiProjects } from "./projectActions";
import { readProjects, saveProject } from "../../../../../shared/conversation/projectCatalog";
import { projectKey } from "../../../../../shared/remote-chat/projectComputer";
import { threadGroups } from "./threadGroups";
import type { GuiState, Thread } from "../../../../../shared/conversation/types";

vi.mock("../../../../../shared/conversation/api", () => ({ guiApi: { request: vi.fn() } }));
const path = "D:/project";
const thread = (id: string, cwd = path): Thread => ({ id, cwd, preview: id, updatedAt: 1, turns: [] });
let state: GuiState;
let projects: GuiProjects;
let report: ReturnType<typeof vi.fn<(error: unknown) => void>>;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  state = { ...initialState(), connection: "ready" };
  report = vi.fn<(error: unknown) => void>();
  projects = new GuiProjects({ getSnapshot: () => state, report,
    setWorkspaceBusy: workspaceBusy => { state = { ...state, workspaceBusy }; },
    patch: (patch) => { state = { ...state, ...patch }; } });
  vi.mocked(guiApi.request).mockResolvedValue({ data: [], nextCursor: null });
});

it("persists project pinning separately from conversation pins and restores the original order on unpin", () => {
  state.threads = [thread("recent", ""), thread("other", "D:/other"), thread("target")];
  projects.pin(path);
  expect(threadGroups(state).map((group) => group.label)).toEqual(["project", "最近", "other"]);
  expect(initialState().pinnedProjects).toEqual([path]);
  expect(state.pins).toEqual([]);
  projects.pin(path);
  expect(threadGroups(state).map((group) => group.label)).toEqual(["最近", "other", "project"]);
  expect(initialState().pinnedProjects).toEqual([]);
});

it("detaches all pages, archived and live chats, preserves other projects and survives refresh and restart", async () => {
  state.threads = [thread("visible"), thread("other", "D:/other")];
  state.conversations = { live: { ...conversation(thread("live")), activeTurn: "running" } };
  state.projects = [path, "D:/other"];
  state.pinnedProjects = [path];
  state.pins = ["visible", "other"];
  state.settings = { ...state.settings, cwd: path };
  state.projectOverrides = { movedAway: "D:/other", movedIn: path };
  saveProject({ path, name: "项目" });
  saveProject({ path: "D:/other", name: "另一个项目" });
  vi.mocked(guiApi.request).mockImplementation(async (request) => {
    if (request.operation !== "list") throw new Error("Unexpected mutation");
    if (request.archived) return { data: [thread("archived")], nextCursor: null };
    if (request.cursor) return { data: [thread("older")], nextCursor: null };
    return { data: [thread("visible"), thread("movedAway"), thread("movedIn", "D:/other")], nextCursor: "page2" };
  });
  expect(await projects.remove(path)).toBe(true);
  expect(state.projectOverrides).toEqual({ movedAway: "D:/other", movedIn: "", visible: "", older: "",
    archived: "", live: "" });
  expect(state.threads.map((entry) => entry.cwd)).toEqual(["", "D:/other"]);
  expect(state.conversations.live.activeTurn).toBe("running");
  expect(state.conversations.live.thread.cwd).toBe("");
  expect(state.pins).toEqual(["other"]);
  expect(state.pinnedProjects).toEqual([]);
  expect(state.settings.cwd).toBe("");
  expect(state.projects).toEqual(["D:/other"]);
  expect(readProjects().map((entry) => entry.path)).toEqual(["D:/other"]);
  expect(initialState().projectOverrides).toEqual(state.projectOverrides);
  const restored = new GuiController();
  await restored.refresh();
  await restored.refresh(true);
  expect(restored.getSnapshot().threads.find((entry) => entry.id === "older")?.cwd).toBe("");
  restored.settings({ cwd: path });
  expect(restored.getSnapshot().projectOverrides.older).toBe("");
  restored.dispose();
});

it("matches old Windows spellings on explicit removal and leaves other same-named folders alone", async () => {
  const extended = "\\\\?\\D:\\project";
  const other = "C:\\project";
  state.threads = [thread("local", extended), thread("other", other)];
  state.projects = [path, other];
  state.pinnedProjects = [extended, other];
  state.projectOverrides = { override: extended, separate: other };
  vi.mocked(guiApi.request).mockResolvedValue({
    data: [thread("override", other), thread("separate"), thread("older", "d:/Project/")],
  });
  expect(await projects.remove(path)).toBe(true);
  expect(state.projectOverrides).toEqual({ override: "", separate: other, older: "", local: "" });
  expect(state.pinnedProjects).toEqual([other]);
  expect(state.threads.map(row => [row.id, row.cwd])).toEqual([["local", ""], ["other", other]]);
});

it("keeps the project and conversations unchanged if an older page cannot be loaded", async () => {
  state.threads = [thread("one")];
  state.projects = [path];
  saveProject({ path, name: "项目" });
  vi.mocked(guiApi.request).mockImplementation(async (request) => {
    if (request.operation === "list" && request.cursor) throw new Error("offline");
    return { data: [thread("one")], nextCursor: "page2" };
  });
  expect(await projects.remove(path)).toBe(false);
  expect(state.projectOverrides).toEqual({});
  expect(state.threads[0].cwd).toBe(path);
  expect(readProjects()).toHaveLength(1);
  expect(state.removingProject).toBeUndefined();
  expect(report).toHaveBeenCalled();
});

it("allows only one removal at a time and respects a project changed while loading", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const removing = projects.remove(path);
  expect(await projects.remove(path)).toBe(false);
  state.projectOverrides.one = "D:/other";
  finish({ data: [thread("one")], nextCursor: null });
  expect(await removing).toBe(true);
  expect(state.projectOverrides.one).toBe("D:/other");
});

const edit = { previousName: "project", name: "New name", path: "D:/next" };
function folderAndIndex() {
  vi.mocked(guiApi.request).mockImplementation(async body => {
    if (body.operation === "projectDirectories") return { directory: body.directory, entries: [] };
    if (body.operation !== "projectThreadIndex") throw new Error("Unexpected operation");
    if (body.archived) return [thread("archived")];
    return [thread("older"), thread("movedAway"), thread("movedIn", "D:/other")];
  });
}

it("renames a project without accessing its folder and rejects stale names", async () => {
  state.threads = [thread("chat")];
  await projects.edit(path, { ...edit, name: "  New name  ", path: "d:/Project/" });
  expect(readProjects()).toEqual([{ name: edit.name, path }]);
  expect(threadGroups(state)[0].label).toBe(edit.name);
  await expect(projects.edit(path, { ...edit, path })).rejects.toThrow("projectActions.changed");
  expect(guiApi.request).not.toHaveBeenCalled();
  expect(state.workspaceBusy).toBe(false);
});

it("keeps projects on other computers separate from the host's local folders", async () => {
  const remote = projectKey("11111111-1111-4111-8111-111111111111", path);
  state.threads = [thread("chat", remote), thread("local")];
  await expect(projects.edit(remote, edit)).rejects.toThrow("fixedFolder");
  await expect(projects.edit(path, { ...edit, path: remote })).rejects.toThrow("fixedFolder");
  await projects.edit(remote, { ...edit, path: remote });
  expect(readProjects()).toEqual([{ name: edit.name, path: remote }]);
  expect(threadGroups(state).map(group => group.label)).toEqual([edit.name, "project"]);
  expect(guiApi.request).not.toHaveBeenCalled();
});

it("keeps the project in its saved position when editing its name or folder", async () => {
  folderAndIndex();
  const other = { name: "Other", path: "D:/other" };
  saveProject({ name: edit.previousName, path });
  saveProject(other);
  await projects.edit(path, { ...edit, path });
  expect(readProjects()).toEqual([other, { name: edit.name, path }]);
  await projects.edit(path, { ...edit, previousName: edit.name });
  expect(readProjects()).toEqual([other, { name: edit.name, path: edit.path }]);
});

it("replaces one folder across active and archived chats, preserving pins, groups and other projects", async () => {
  folderAndIndex();
  state.threads = [thread("chat", "d:/PROJECT/"), thread("other", "D:/other")];
  state.conversations = { open: conversation(thread("open")) };
  state.settings = { ...state.settings, cwd: path };
  state.projects = [path, "D:/other"];
  state.pinnedProjects = [path];
  state.pins = ["chat"];
  state.projectOverrides = { movedIn: path, movedAway: "D:/other" };
  state.grouping = { groups: [{ id: "a", name: "Group", parentId: null }], projects: { [path]: "a" }, threads: {} };
  saveProject({ name: edit.previousName, path });
  await projects.edit(path, edit);
  expect(readProjects()).toEqual([{ path: edit.path, name: edit.name }]);
  expect(state.conversations.open.thread.cwd).toBe(edit.path);
  expect(state.threads.map(row => row.cwd)).toEqual([edit.path, "D:/other"]);
  expect(initialState()).toMatchObject({
    projects: [edit.path, "D:/other"], pinnedProjects: [edit.path], pins: ["chat"],
    settings: { cwd: edit.path }, grouping: { projects: { [edit.path]: "a" } },
    projectOverrides: { chat: edit.path, open: edit.path, movedIn: edit.path, movedAway: "D:/other",
      older: edit.path, archived: edit.path },
  });
  expect(initialState().grouping.projects).not.toHaveProperty(path);
  expect(guiApi.request).toHaveBeenCalledTimes(3);
});

it("does not merge with an existing project, move a running conversation or retarget queued messages", async () => {
  folderAndIndex();
  state.threads = [thread("one")];
  state.projects = [path, "d:/NEXT/"];
  await expect(projects.edit(path, edit)).rejects.toThrow("folderInUse");
  state.projects = [path];
  state.conversations = { one: { ...conversation(thread("one")), activeTurn: "running" } };
  await expect(projects.edit(path, edit)).rejects.toThrow("waitForTheCurrentTask");
  state.conversations = {};
  state.queued.older = [{ id: "later", text: "", skills: [], images: [], model: "", effort: "", access: "read-only" }];
  await expect(projects.edit(path, edit)).rejects.toThrow("waitForTheCurrentTask");
  expect(state.threads[0].cwd).toBe(path);
  expect(readProjects()).toEqual([]);
  expect(state.workspaceBusy).toBe(false);
});

it("leaves the original project intact on failed validation, indexing or storage", async () => {
  folderAndIndex();
  state.projects = [path];
  saveProject({ name: edit.previousName, path });
  vi.mocked(guiApi.request).mockResolvedValueOnce({ directory: "" });
  await expect(projects.edit(path, edit)).rejects.toThrow("chooseAValidProjectFolder");
  vi.mocked(guiApi.request).mockResolvedValueOnce({ directory: edit.path }).mockRejectedValueOnce(new Error("offline"));
  await expect(projects.edit(path, edit)).rejects.toThrow("couldNotSaveTheProject");
  const write = Storage.prototype.setItem;
  const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (value.includes(edit.name)) throw new Error("quota");
    write.call(this, key, value);
  });
  try {
    await expect(projects.edit(path, edit)).rejects.toThrow("couldNotSaveTheProject");
  } finally { storage.mockRestore(); }
  expect(state.workspaceBusy).toBe(false);
  expect(state.projects).toEqual([path]);
  expect(initialState().projectOverrides).toEqual({});
  expect(readProjects()).toEqual([{ name: edit.previousName, path }]);
  expect(localStorage.length).toBe(1);
});
