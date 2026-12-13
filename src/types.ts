export type SectionType = "NOTES" | "QUESTIONS" | "RESOURCES" | "SUB TOPICS";

export type ModuleSectionType = "OVERVIEW" | "SUBTOPICS";

export type StudyCapableSection = "NOTES" | "QUESTIONS";

export type StorageSectionType =
  | SectionType
  | "OVERVIEW"
  | "NOTES_STUDY"
  | "QUESTIONS_STUDY";

export type CopyMode = "master" | "study";

export type PanelKey = "notes" | "recent_tasks" | "journal";

export interface TopicNode {
  id: number;
  name: string;
  order_index: number;
  parent_id: number | null;
  tag_ids: number[];
  is_module: boolean;
}

export interface TagItem {
  id: number;
  name: string;
  count: number;
}

export interface TopicsTreeResponse {
  topics: TopicNode[];
  tags: TagItem[];
}

export interface NoteData {
  id: number | null;
  topic_id: number;
  section_type: StorageSectionType;
  content: string;
  tags: string[];
}

export interface SearchResult {
  topic_id: number;
  topic_name: string;
  section_type: SectionType;
  plain_text: string;
}

export interface TopicTask {
  id: number;
  topic_id: number;
  content: string;
  is_completed: boolean;
}

export type PlannerTaskStatus = "todo" | "in_progress" | "completed" | "skipped" | "overdue";

export interface PlannerTask {
  id: number;
  title: string;
  description: string;
  status: PlannerTaskStatus;
  due_date: string | null;
  tracked_seconds: number;
}

export interface JournalEntry {
  id: number;
  entry_date: string;
  content: string;
}
