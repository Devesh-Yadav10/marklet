export interface TextAnchor {
  /** Exact selected text */
  exact: string;
  /** Up to 32 chars before the selection */
  prefix: string;
  /** Up to 32 chars after the selection */
  suffix: string;
  /** Character offset of the selection within document text */
  textOffset: number;
}

export interface ClipSource {
  url: string;
  title: string;
  siteName?: string;
  anchor?: TextAnchor;
}

export interface Clip {
  id: string;
  kind: 'text';
  quote: string;
  note: string;
  tags: string[];
  source: ClipSource;
  createdAt: number;
  updatedAt: number;
  /** Soft-delete tombstone; undefined = active */
  deletedAt?: number;
}

export interface ReviewEntry {
  /** `${clipId}:${YYYY-MM-DD}` */
  id: string;
  clipId: string;
  reviewedAt: number;
}

export type ThemeMode = 'system' | 'light' | 'dark';
export type LangMode = 'auto' | 'zh' | 'en';

export interface Settings {
  theme: ThemeMode;
  lang: LangMode;
  /** Show floating button on text selection */
  floatButton: boolean;
  /** Daily review cards in popup */
  dailyReview: boolean;
  /** Auto-collapse note editor after repeated skips */
  adaptiveNote: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  lang: 'auto',
  floatButton: true,
  dailyReview: true,
  adaptiveNote: true,
};

export interface ExportBundle {
  app: 'marklet';
  version: 1;
  exportedAt: number;
  clips: Clip[];
}

/** Runtime messages between content script / pages and background */
export type Msg =
  | { type: 'save-clip'; data: { quote: string; note: string; tags: string[]; source: ClipSource } }
  | { type: 'get-clips-for-url'; url: string }
  | { type: 'update-clip'; id: string; patch: Partial<Pick<Clip, 'note' | 'tags' | 'quote'>> }
  | { type: 'delete-clip'; id: string }
  | { type: 'save-selection' }
  | { type: 'open-library' };
