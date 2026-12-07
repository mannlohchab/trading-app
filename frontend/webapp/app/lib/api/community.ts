// Community feed (`/api/v1/community`): posts about pairs, likes and pagination, for the dock's
// community panel. Same endpoints the mobile app uses.
import { apiFetch } from "./client";

export interface CommunityAuthor {
  id: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
}

export interface CommunityPost {
  id: string;
  content: string;
  exchange: string | null;
  symbol: string | null;
  likeCount: number;
  commentCount: number;
  isEditorsPick: boolean;
  isOwn: boolean;
  createdAt: string;
  editedAt: string | null;
  imageUrl: string | null;
  author: CommunityAuthor;
  liked: boolean;
  bookmarked: boolean;
}

export type FeedTab = "foryou" | "editors" | "following" | "saved";

export function authorName(author: CommunityAuthor): string {
  return author.displayName || author.username || "Trader";
}

export async function fetchFeed(
  options: { tab?: FeedTab; symbol?: string; cursor?: string; limit?: number } = {},
  signal?: AbortSignal,
): Promise<{ posts: CommunityPost[]; nextCursor: string | null }> {
  const params = new URLSearchParams();
  if (options.tab) params.set("tab", options.tab);
  if (options.symbol) params.set("symbol", options.symbol);
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit) params.set("limit", String(options.limit));
  const qs = params.toString();
  return apiFetch(`/api/v1/community/feed${qs ? `?${qs}` : ""}`, { signal });
}

export async function createPost(content: string, symbol?: string | null): Promise<CommunityPost> {
  const { post } = await apiFetch<{ post: CommunityPost }>("/api/v1/community/posts", {
    method: "POST",
    body: { content, symbol: symbol ?? null },
  });
  return post;
}

export async function setPostLiked(id: string, liked: boolean): Promise<void> {
  await apiFetch(`/api/v1/community/posts/${id}/like`, { method: liked ? "PUT" : "DELETE" });
}
