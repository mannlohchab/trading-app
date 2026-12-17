// Community (`/api/v1/community`): posts with photos and video, threads of replies, likes, saves
// and follows. The Elysia API authenticates and forwards to the community service; the web app,
// the dock's community panel and the mobile app all use these endpoints.
import { ApiError, apiFetch } from "./client";

export interface CommunityAuthor {
  id: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  /** The tradinggurukul.ai account. */
  verified?: boolean;
}

export interface CommunityMedia {
  id: string;
  kind: "image" | "video";
  status: "processing" | "ready" | "failed";
  /** The image, or the video's HLS master playlist. Null until a video is ready. */
  url: string | null;
  posterUrl: string | null;
  width: number | null;
  height: number | null;
  durationSeconds: number | null;
  /** 0–100 while a video is being encoded. */
  progress: number;
  error: string | null;
}

export interface CommunityPost {
  id: string;
  content: string;
  exchange: string | null;
  symbol: string | null;
  likeCount: number;
  commentCount: number;
  replyCount: number;
  isEditorsPick: boolean;
  isOwn: boolean;
  createdAt: string;
  editedAt: string | null;
  imageUrl: string | null;
  media: CommunityMedia[];
  author: CommunityAuthor;
  liked: boolean;
  bookmarked: boolean;
  following: boolean;
  /** Hidden after reports; only the author sees it. */
  hidden: boolean;
  /** Its video is still being processed; only the author sees it until it is ready. */
  pending: boolean;
  parentId: string | null;
  rootId: string | null;
  replyTo: { id: string; username: string | null; displayName: string } | null;
}

export interface CommunityProfile {
  user: CommunityAuthor & { isOwn: boolean };
  postCount: number;
  followerCount: number;
  followingCount: number;
  following: boolean;
}

export type FeedTab = "foryou" | "editors" | "following" | "saved";
export type ProfileKind = "posts" | "replies" | "media";

export const LIMITS = { post: 5000, reply: 2000, mediaPerPost: 4 } as const;
export const ACCEPTED_FILES = "image/jpeg,image/png,image/webp,image/gif,video/mp4,video/quicktime,video/webm,.mov,.mkv";

export function authorName(author: Pick<CommunityAuthor, "displayName" | "username">): string {
  return author.displayName || author.username || "Trader";
}

/**
 * Media links are absolute (the mobile app needs that). In the browser the API is on this page's
 * origin behind `/api`, so use the path: the request stays same-origin whatever host the link names.
 */
export function mediaSrc(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("/")) return url;
  try {
    const parsed = new URL(url);
    return parsed.pathname.startsWith("/api/") ? parsed.pathname : url;
  } catch {
    return undefined;
  }
}

const BASE = "/api/v1/community";
const id = encodeURIComponent;

export async function fetchFeed(
  options: { tab?: FeedTab; symbol?: string; author?: string; kind?: ProfileKind; cursor?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<{ posts: CommunityPost[]; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (options.tab) params.set("tab", options.tab);
  if (options.symbol) params.set("symbol", options.symbol);
  if (options.author) params.set("author", options.author);
  if (options.kind) params.set("kind", options.kind);
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit) params.set("limit", String(options.limit));
  const qs = params.toString();
  return apiFetch(`${BASE}/feed${qs ? `?${qs}` : ""}`, { signal });
}

export interface NewPost {
  content: string;
  symbol?: string | null;
  mediaIds?: string[];
  /** Makes it a reply. */
  parentId?: string | null;
}

/** `createPost("text", "BTCUSDT")` or `createPost({ content, mediaIds, parentId })`. */
export async function createPost(input: NewPost | string, symbol?: string | null): Promise<CommunityPost> {
  const body: NewPost = typeof input === "string" ? { content: input, symbol: symbol ?? null } : input;
  const { post } = await apiFetch<{ post: CommunityPost }>(`${BASE}/posts`, { method: "POST", body });
  return post;
}

export async function fetchPost(postId: string, signal?: AbortSignal): Promise<CommunityPost> {
  return (await apiFetch<{ post: CommunityPost }>(`${BASE}/posts/${id(postId)}`, { signal })).post;
}

export interface Thread {
  post: CommunityPost;
  /** The posts this one replies to, top-level first. */
  ancestors: CommunityPost[];
  replies: CommunityPost[];
  nextCursor: string | null;
}

export function fetchThread(postId: string, signal?: AbortSignal): Promise<Thread> {
  return apiFetch(`${BASE}/posts/${id(postId)}/thread`, { signal });
}

export function fetchReplies(postId: string, cursor: string): Promise<{ replies: CommunityPost[]; nextCursor: string | null }> {
  return apiFetch(`${BASE}/posts/${id(postId)}/replies?cursor=${id(cursor)}`);
}

export async function deletePost(postId: string): Promise<void> {
  await apiFetch(`${BASE}/posts/${id(postId)}`, { method: "DELETE" });
}

export async function setPostLiked(postId: string, liked: boolean): Promise<void> {
  await apiFetch(`${BASE}/posts/${id(postId)}/like`, { method: liked ? "PUT" : "DELETE" });
}

export async function setPostSaved(postId: string, saved: boolean): Promise<void> {
  await apiFetch(`${BASE}/posts/${id(postId)}/bookmark`, { method: saved ? "PUT" : "DELETE" });
}

export const REPORT_REASONS = [
  { id: "SPAM", label: "Spam" },
  { id: "HARASSMENT", label: "Harassment" },
  { id: "MISLEADING", label: "Misleading content" },
  { id: "INAPPROPRIATE", label: "Other inappropriate content" },
] as const;

export async function reportPost(postId: string, reason: string): Promise<void> {
  await apiFetch(`${BASE}/posts/${id(postId)}/report`, { method: "POST", body: { reason } });
}

export function fetchProfile(userId: string, signal?: AbortSignal): Promise<CommunityProfile> {
  return apiFetch(`${BASE}/users/${id(userId)}`, { signal });
}

export async function setFollowing(userId: string, following: boolean): Promise<void> {
  await apiFetch(`${BASE}/users/${id(userId)}/follow`, { method: following ? "PUT" : "DELETE" });
}

// --- Uploads ----------------------------------------------------------------------------------

export async function fetchMedia(mediaId: string, signal?: AbortSignal): Promise<CommunityMedia> {
  return (await apiFetch<{ media: CommunityMedia }>(`${BASE}/media/${id(mediaId)}`, { signal })).media;
}

/** Throws away an upload that was not posted. */
export async function discardMedia(mediaId: string): Promise<void> {
  await apiFetch(`${BASE}/media/${id(mediaId)}`, { method: "DELETE" });
}

/**
 * Uploads one photo or video. `onProgress` gets 0–1 as the bytes go up (fetch cannot report that,
 * hence XMLHttpRequest). A photo comes back ready; a video comes back `processing`: poll
 * `fetchMedia` until it is ready.
 */
export function uploadMedia(file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<CommunityMedia> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${BASE}/media`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded / e.total);
    };
    xhr.onload = () => {
      let json: { media?: CommunityMedia; error?: string; code?: string; fields?: Record<string, string> } = {};
      try {
        json = JSON.parse(xhr.responseText || "{}");
      } catch {
        // Not JSON: a proxy's own error page.
      }
      if (xhr.status >= 200 && xhr.status < 300 && json.media) return resolve(json.media);
      const fieldMessage = json.fields ? Object.values(json.fields)[0] : undefined;
      const fallback = xhr.status === 413 ? "That file is too large." : `Upload failed (${xhr.status})`;
      reject(new ApiError(xhr.status, fieldMessage ?? json.error ?? fallback, json.code, json.fields));
    };
    xhr.onerror = () => reject(new TypeError("Network error"));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort(), { once: true });
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

/** "0:07", "12:40". */
export function formatDuration(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** 1234 → "1.2K". Counts under a thousand are shown as they are. */
export function formatCount(n: number): string {
  if (n < 1000) return String(n);
  // 999,500 and up would round to "1000K".
  if (n < 999_500) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
