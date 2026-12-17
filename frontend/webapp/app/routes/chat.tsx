// Old links to one conversation (/c/:id): the AI home shows it now, with the rest of the history.
import { useEffect } from "react";
import { Navigate, useParams } from "react-router";
import { useAiActions } from "../lib/ai-chat";

export default function ChatRedirect() {
  const { id } = useParams();
  const { openConversation } = useAiActions();
  useEffect(() => {
    if (id) openConversation(id, "home");
  }, [id, openConversation]);
  return <Navigate to="/home" replace />;
}
