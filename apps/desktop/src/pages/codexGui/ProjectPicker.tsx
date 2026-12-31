import { uiText, guiLocale } from "../../../../../shared/localization/uiText";
import { ProjectExplorer } from '../../../../../shared/project-explorer/ProjectExplorer';
import { loadProjectExplorer, mutateProjectExplorer } from './projectExplorerClient';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { isDesktopApp } from '../../api/backend';
import { CreateProjectDialog } from './CreateProjectDialog';
import { GitProjectDialog } from '../../../../../shared/git/project/GitProjectDialog';
import { localGitClient } from './localGitClient';
import { folderName, projectName, readProjects, saveProject, type SavedProject } from '../../../../../shared/conversation/projectCatalog';
import { ProjectFolderPicker } from '../../../../../shared/conversation/ProjectFolderPicker';
import { PROJECT_PREFIX } from '../../../../../shared/remote-chat/projectComputer';
import { WorkspacePicker } from '../../../../../shared/conversation/WorkspacePicker';
import { ConversationWorkspaceStatus } from '../../../../../shared/conversation/ConversationWorkspaceStatus';
import { useProjectFolderDrop } from './useProjectFolderDrop';
import { ProjectBar } from '../../../../../shared/conversation/ProjectBar';
import dropStyles from '../../../../../shared/conversation/ProjectPicker.module.less';
import layout from '../../../../../shared/conversation/styles.module.less';

interface ProjectPickerProps {
  value: string; projects: string[]; disabled: boolean;
  onChange: (cwd: string) => void; onError: (error: unknown) => void;
  draft: boolean; onBusyChange: (busy: boolean) => void; hostPicker?: ReactNode;
  projectRunning?: boolean; branchDisabled?: boolean;
  actions?: ReactNode; running?: boolean; active?: boolean; dropTarget?: RefObject<HTMLElement>;
  dropState?: { dragging: boolean; reading: boolean };
}

export function ProjectPicker({ value, projects, disabled, onChange, onError,
  draft, onBusyChange, hostPicker, actions, running = false, active = true,
  projectRunning = running, branchDisabled = disabled,
  dropTarget, dropState }: ProjectPickerProps) {
  const [creating, setCreating] = useState(false);
  const [gitProject, setGitProject] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [catalog, setSaved] = useState(readProjects);
  const saved = catalog.filter(project => !project.path.startsWith(PROJECT_PREFIX));
  useEffect(() => { setSaved(readProjects()); }, [projects]);
  useEffect(() => { setGitProject(false); }, [value]);
  const trigger = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const close = () => { setCreating(false); setBrowsing(false); setGitProject(false); trigger.current?.focus(); };
  useEffect(() => {
    if (disabled || !active || running) { setCreating(false); setBrowsing(false); setGitProject(false); }
  }, [disabled, active, running]);
  const create = (project: SavedProject) => {
    if (disabled) return;
    try {
      setSaved(saveProject(project)); onChange(project.path); close();
    } catch { onError(new Error(uiText("client.conversation.couldNotSaveTheProjectPleaseTryAgain"))); }
  };
  const folderDrop = useProjectFolderDrop({ target: dropTarget ?? bar,
    allowFileAttachments: true,
    enabled: !dropState && active && draft && !disabled && !creating && !browsing && !gitProject,
    onFolder: path => create({ path, name: projectName(path) }), onError });
  const drop = dropState ?? folderDrop;
  const trailing = <>
    {!running && !draft && !hostPicker && <span className={layout.localLabel}>
      {isDesktopApp ? uiText("client.git.local") : uiText("client.conversation.remoteAiHost")}</span>}
    {hostPicker}
  </>;
  return <>
    <ProjectBar barRef={bar} active={active} scope={value} trailing={trailing}
      hint={(drop.dragging || drop.reading) && <div className={dropStyles.dropHint} role="status">
        <span>{drop.reading ? uiText("client.chat.addingAttachments")
          : uiText("client.composer.dropToAddFilesOrFolders")}</span>
      </div>}>
      <ProjectFolderPicker value={value} disabled={disabled || running} triggerRef={trigger}
        projects={[...saved, ...projects.map(path => ({ path, name: folderName(path) }))]}
        onChange={onChange} onClear={() => onChange('')} onOpen={() => setSaved(readProjects())}
        onBrowse={() => setBrowsing(true)} onGit={() => setGitProject(true)}
        onAdd={() => setCreating(true)} addLabel={uiText("client.conversation.newProject")} />
      {draft && !running
        ? <WorkspacePicker key={value} cwd={value} disabled={disabled} enabled={active}
          projectRunning={projectRunning} onChange={onChange} onBusyChange={onBusyChange} />
        : <ConversationWorkspaceStatus key={value} cwd={value} enabled={active} disabled={branchDisabled}
          projectRunning={projectRunning} onBusyChange={onBusyChange} />}
      {actions}
    </ProjectBar>
    {creating && <CreateProjectDialog disabled={disabled} onCreate={create} onError={onError}
      onClose={close} />}
    {gitProject && <GitProjectDialog cwd={value} load={loadProjectExplorer} mutate={mutateProjectExplorer}
      sync={localGitClient.sync} close={close} choose={project => create({ path: project.cwd, name: project.label })}
      projects={[...saved.map(project => ({ cwd: project.path, label: project.name })),
        ...projects.map(path => ({ cwd: path, label: folderName(path) }))]} />}
    {browsing && <ProjectExplorer cwd={value} load={loadProjectExplorer} mutate={mutateProjectExplorer}
      projects={[...saved.map(project => ({ cwd: project.path, label: project.name })),
        ...projects.map(path => ({ cwd: path, label: folderName(path) }))]}
      close={close} choose={project => create({ path: project.cwd, name: project.label })}
      t={uiText} locale={guiLocale()} />}
  </>;
}
