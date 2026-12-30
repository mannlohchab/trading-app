import { useToast } from "../ui/Toast";

/** The start of an order's ID; the whole of it on hover, and copied on click. */
export function OrderId({ id }: { id: string }) {
  const { toast } = useToast();
  return (
    <button
      type="button"
      title={`${id} (click to copy)`}
      aria-label={`Copy order ID ${id}`}
      onClick={(e) => {
        e.stopPropagation(); // The row itself does something else.
        void navigator.clipboard.writeText(id).then(
          () => toast({ tone: "success", title: "Order ID copied" }),
          () => toast({ tone: "error", title: "Couldn't copy the order ID", description: id }),
        );
      }}
      className="num text-ex-muted hover:text-ex-text"
    >
      {id.slice(0, 8)}
    </button>
  );
}
