import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  JournalEntry,
  NoteData,
  PlannerTask,
  SearchResult,
  TopicsTreeResponse,
  TopicTask,
} from "./types";

export const api = {
  listTopicsTree: () => invoke<TopicsTreeResponse>("list_topics_tree"),
  createTopic: (name: string, parentId: number | null = null, isModule = false) =>
    invoke<number>("create_topic", { name, parentId, isModule }),
  renameTopic: (id: number, newName: string) =>
    invoke<void>("rename_topic", { id, newName }),
  deleteTopic: (id: number) => invoke<number[]>("delete_topic", { id }),
  reorderTopic: (id: number, direction: -1 | 1) =>
    invoke<void>("reorder_topic", { id, direction }),
  moveTopic: (id: number, newParentId: number | null) =>
    invoke<void>("move_topic", { id, newParentId }),
  addTopicTag: (topicId: number, tagName: string) =>
    invoke<void>("add_topic_tag", { topicId, tagName }),
  removeTopicTag: (topicId: number, tagName: string) =>
    invoke<void>("remove_topic_tag", { topicId, tagName }),

  getNote: (topicId: number, sectionType: string) =>
    invoke<NoteData>("get_note", { topicId, sectionType }),
  saveNote: (topicId: number, sectionType: string, content: string, packNow = false) =>
    invoke<number>("save_note", {
      topicId,
      sectionType,
      content,
      packNow,
    }),
  flushVault: (topicId?: number) =>
    invoke<void>("flush_vault", { topicId: topicId ?? null }),
  exportFoliumPackage: (topicId: number, destPath: string) =>
    invoke<void>("export_folium_package", { topicId, destPath }),
  exportFoliumModule: (topicId: number, destPath: string) =>
    invoke<void>("export_folium_module", { topicId, destPath }),
  importFoliumPackage: (srcPath: string, parentId: number | null = null) =>
    invoke<{ id: number; name: string; imported_module_ids: number[] }>(
      "import_folium_package",
      { srcPath, parentId },
    ),
  searchNotes: (query: string, sectionFilter: string) =>
    invoke<SearchResult[]>("search_notes", { query, sectionFilter }),

  saveUploadedImage: (srcPath: string, topicId?: number) =>
    invoke<string>("save_uploaded_image", { srcPath, topicId: topicId ?? null }),
  saveUploadedImageBytes: (base64Data: string, ext: string, topicId?: number) =>
    invoke<string>("save_uploaded_image_bytes", {
      base64Data,
      ext,
      topicId: topicId ?? null,
    }),
  exportTextFile: (
    destPath: string,
    content: string,
    assets?: { src_path: string; dest_rel_name: string }[],
  ) => invoke<void>("export_text_file", { destPath, content, assets }),

  listTopicTasks: (topicId: number) =>
    invoke<TopicTask[]>("list_topic_tasks", { topicId }),
  createTopicTask: (topicId: number, content: string) =>
    invoke<number>("create_topic_task", { topicId, content }),
  toggleTopicTask: (taskId: number, isCompleted: boolean) =>
    invoke<void>("toggle_topic_task", { taskId, isCompleted }),
  deleteTopicTask: (taskId: number) =>
    invoke<void>("delete_topic_task", { taskId }),

  listPlannerTasks: () => invoke<PlannerTask[]>("list_planner_tasks"),
  createPlannerTask: (title: string, description: string, dueDate: string | null) =>
    invoke<number>("create_planner_task", { title, description, dueDate }),
  updatePlannerTask: (
    id: number,
    title: string,
    description: string,
    status: string,
    dueDate: string | null,
    trackedSeconds: number,
  ) =>
    invoke<void>("update_planner_task", {
      id,
      title,
      description,
      status,
      dueDate,
      trackedSeconds,
    }),
  deletePlannerTask: (id: number) =>
    invoke<void>("delete_planner_task", { id }),
  carryForwardTasks: (todayStr: string) =>
    invoke<void>("carry_forward_tasks", { todayStr }),
  archiveCompletedTasks: () => invoke<void>("archive_completed_tasks"),

  listJournalEntries: () => invoke<JournalEntry[]>("list_journal_entries"),
  getJournalEntry: (entryDate: string) =>
    invoke<JournalEntry | null>("get_journal_entry", { entryDate }),
  upsertJournalEntry: (entryDate: string, content: string) =>
    invoke<number>("upsert_journal_entry", { entryDate, content }),
  deleteJournalEntry: (entryDate: string) =>
    invoke<void>("delete_journal_entry", { entryDate }),

  getAppState: (key: string) => invoke<string | null>("get_app_state", { key }),
  setAppState: (key: string, value: string) =>
    invoke<void>("set_app_state", { key, value }),
  setAppStateBatch: (entries: Record<string, string>) =>
    invoke<void>("set_app_state_batch", { entries }),
  getAllAppState: () => invoke<Record<string, string>>("get_all_app_state"),
  getDbPath: () => invoke<string>("get_db_path"),
  getVaultPath: () => invoke<string>("get_vault_path"),
  confirmAppClose: () => invoke<void>("confirm_app_close"),

  refBrowserNavigate: (
    tabId: string,
    url: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => invoke<void>("ref_browser_navigate", { tabId, url, x, y, width, height }),
  refBrowserBounds: (
    activeTabId: string | null,
    x: number,
    y: number,
    width: number,
    height: number,
    visible: boolean,
  ) => invoke<void>("ref_browser_bounds", { activeTabId, x, y, width, height, visible }),
  refBrowserCloseTab: (tabId: string) => invoke<void>("ref_browser_close_tab", { tabId }),
  refBrowserBack: (tabId: string) => invoke<void>("ref_browser_back", { tabId }),
  refBrowserForward: (tabId: string) => invoke<void>("ref_browser_forward", { tabId }),
  refBrowserReload: (tabId: string) => invoke<void>("ref_browser_reload", { tabId }),
  refBrowserOpenExternal: (url: string) => invoke<void>("ref_browser_open_external", { url }),
  refBrowserSetInteractive: (interactive: boolean) =>
    invoke<void>("ref_browser_set_interactive", { interactive }),

  pickImageFile: () =>
    open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"] }],
    }),
  pickFoliumFile: () =>
    open({
      multiple: false,
      filters: [{ name: "Folium Package", extensions: ["folium"] }],
    }),
  pickReferenceFile: () =>
    open({
      multiple: false,
      filters: [
        { name: "Documents", extensions: ["pdf", "html", "htm", "txt", "png", "jpg"] },
      ],
    }),
  pickSavePath: (defaultPath: string, filterName: string, extensions: string[]) =>
    save({
      defaultPath,
      filters: [{ name: filterName, extensions }],
    }),
  toAssetUrl: (localPath: string) => convertFileSrc(localPath),
};
