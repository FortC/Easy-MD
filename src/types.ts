// 与 Rust 端 serde 模型一一对应（字段名保持 snake_case）
export interface Heading {
  level: number;
  text: string;
  line: number;
}

export interface NoteLink {
  raw: string;
  target: string;
  subpath: string | null;
  alias: string | null;
  embed: boolean;
  line: number;
}

export interface BlockId {
  id: string;
  line: number;
}

export interface NoteIndex {
  path: string;
  title: string;
  aliases: string[];
  tags: string[];
  headings: Heading[];
  links: NoteLink[];
  block_ids: BlockId[];
  mtime: number;
  size: number;
}

export interface Backlink {
  source: string;
  source_title: string;
  link: NoteLink;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface ResolveResult {
  path: string | null;
  ambiguous: boolean;
}

export type EntryKind = "dir" | "md" | "canvas" | "graph" | "image" | "text" | "other";

export interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  kind: EntryKind;
  mtime?: number;
}

export interface TextFileMeta {
  content: string;
  encoding: string;
  eol: "LF" | "CRLF";
}

export interface VaultEntry {
  path: string;
  name: string;
  last_opened: string;
}

export interface OpenVaultResult {
  root: string;
  notes: NoteIndex[];
}

export interface McpToolMap {
  list?: string | null;
  download?: string | null;
  upload?: string | null;
  delete?: string | null;
  mkdir?: string | null;
}

export interface McpServerConfig {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  enabled: boolean;
  tool_map: McpToolMap;
}

export interface SnippetState {
  name: string;
  enabled: boolean;
}

export interface AppSettings {
  theme: string;
  attachments_dir: string;
  templates_dir: string;
  daily_dir: string;
  daily_format: string;
  daily_template?: string | null;
  daily_tag: string;
  last_vault: string | null;
  mcp_configs: McpServerConfig[];
  active_mcp: string | null;
  sync_interval_minutes: number;
  css_snippets: SnippetState[];
  ai_provider: string;
  ai_base_url: string;
  ai_api_key: string;
  ai_model: string;
  language: string;
  font_scale: string;
  log_template: string;
  log_templates_dir: string;
  log_template_name: string;
  /** 外部文件（右键/双击打开）默认处理方式：ask = 每次询问 | vault | temp */
  os_open_mode: OsOpenMode;
  /** 窗口关闭行为：ask = 每次询问 | tray = 最小化到托盘 | exit = 退出程序 */
  close_action: CloseAction;
  /** 编辑器：显示行号 */
  show_line_numbers: boolean;
  /** 编辑器：自动换行 */
  word_wrap: boolean;
  /** 编辑器：显示格式工具栏 */
  show_format_bar: boolean;
  /** 编辑器：源码使用等宽字体 */
  editor_font_mono: boolean;
  /** 编辑器：缩进空格数（2 或 4） */
  tab_size: number;
  /** 启动时自动检查灰度更新 */
  auto_check_update: boolean;
  /** 更新通道：stable | beta */
  update_channel: string;
  /** 自建发布服务公开只读 HTTPS 基址 */
  update_base_url: string;
}

export interface UpdateClientInfo {
  current_version: string;
  app_id: string;
  platform: string;
  channel: string;
  cohort: number;
  base_url: string;
  auto_check: boolean;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  channel: string;
  cohort: number;
  rollout_percent: number;
  eligible: boolean;
  has_update: boolean;
  notes: string;
  published_at: string;
  total_size: number;
  manifest_path: string;
  installer_url: string | null;
}

export interface UpdateProgressPayload {
  phase: "scanning" | "downloading" | "verifying" | "applying" | string;
  done: number;
  total: number;
  downloaded_bytes: number;
  reused_bytes: number;
  total_bytes: number;
  percent: number;
}

export interface UpdateApplyResult {
  mode: "incremental_restart" | "manual_installer" | string;
  version: string;
  downloaded_bytes: number;
  reused_bytes: number;
  total_bytes: number;
  installer_url: string | null;
}

export type OsOpenMode = "ask" | "vault" | "temp";
export type CloseAction = "ask" | "tray" | "exit";

export const defaultSettings = (): AppSettings => ({
  theme: "dark",
  attachments_dir: "assets",
  templates_dir: "templates",
  daily_dir: "daily",
  daily_format: "YYYY-MM-DD",
  daily_template: null,
  daily_tag: "",
  last_vault: null,
  mcp_configs: [],
  active_mcp: null,
  sync_interval_minutes: 0,
  css_snippets: [],
  ai_provider: "openai",
  ai_base_url: "https://api.openai.com/v1",
  ai_api_key: "",
  ai_model: "gpt-4o-mini",
  language: "zh",
  font_scale: "sm",
  log_template: "",
  log_templates_dir: "log-templates",
  log_template_name: "",
  os_open_mode: "ask",
  close_action: "ask",
  show_line_numbers: true,
  word_wrap: true,
  show_format_bar: true,
  editor_font_mono: false,
  tab_size: 2,
  auto_check_update: true,
  update_channel: "stable",
  update_base_url: "https://www.clblog.online/dl",
});

/** vault-changed 事件载荷 */
export interface VaultChangedPayload {
  updated: NoteIndex[];
  removed: string[];
  canvas_changed: string[];
  graph_changed: string[];
  /** 新增/修改的资源文件（vault 相对路径） */
  assets_added: string[];
  /** 删除的资源文件 */
  assets_removed: string[];
}

/** .graph 图谱文件（JSON）模型 */
export interface GraphNode {
  id: string;
  label: string;
  /** 绑定的笔记相对路径（双击可打开） */
  note?: string;
  x?: number;
  y?: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  label?: string;
}

export interface GraphDoc {
  version: 1;
  mode: "manual";
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export type EditMode = "source" | "preview" | "split";
export type MainView = "editor" | "graph" | "canvas" | "calendar" | "jot";
export type LeftTab = "notes" | "jots" | "tags";
export type RightTab = "outline" | "backlinks" | "props";
