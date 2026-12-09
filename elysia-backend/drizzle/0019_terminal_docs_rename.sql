-- The terminal's saved documents take their final names. Renames only: rows, ids and sequence positions are kept.
ALTER TABLE "mws_docs" RENAME TO "terminal_docs";--> statement-breakpoint
ALTER TABLE "mws_doc_versions" RENAME TO "terminal_doc_versions";--> statement-breakpoint
ALTER SEQUENCE "mws_docs_id_seq" RENAME TO "terminal_docs_id_seq";--> statement-breakpoint
ALTER SEQUENCE "mws_doc_versions_id_seq" RENAME TO "terminal_doc_versions_id_seq";--> statement-breakpoint
ALTER TABLE "terminal_docs" RENAME CONSTRAINT "mws_docs_pkey" TO "terminal_docs_pkey";--> statement-breakpoint
ALTER TABLE "terminal_doc_versions" RENAME CONSTRAINT "mws_doc_versions_pkey" TO "terminal_doc_versions_pkey";--> statement-breakpoint
ALTER TABLE "terminal_docs" RENAME CONSTRAINT "mws_docs_visibility_chk" TO "terminal_docs_visibility_chk";--> statement-breakpoint
ALTER TABLE "terminal_docs" RENAME CONSTRAINT "mws_docs_user_id_users_id_fk" TO "terminal_docs_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "terminal_doc_versions" RENAME CONSTRAINT "mws_doc_versions_doc_id_mws_docs_id_fk" TO "terminal_doc_versions_doc_id_terminal_docs_id_fk";--> statement-breakpoint
ALTER TABLE "terminal_doc_versions" RENAME CONSTRAINT "mws_doc_versions_user_id_users_id_fk" TO "terminal_doc_versions_user_id_users_id_fk";--> statement-breakpoint
ALTER INDEX "mws_docs_user_kind_idx" RENAME TO "terminal_docs_user_kind_idx";--> statement-breakpoint
ALTER INDEX "mws_docs_library_idx" RENAME TO "terminal_docs_library_idx";--> statement-breakpoint
ALTER INDEX "mws_doc_versions_doc_idx" RENAME TO "terminal_doc_versions_doc_idx";--> statement-breakpoint
ALTER TRIGGER "mws_docs_set_updated_at" ON "terminal_docs" RENAME TO "terminal_docs_set_updated_at";--> statement-breakpoint
-- Postgres 18 also names NOT NULL constraints after the table; rename any that exist (no-op on older versions).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.conrelid::regclass AS tbl, c.conname FROM pg_constraint c
           WHERE c.conrelid IN ('terminal_docs'::regclass, 'terminal_doc_versions'::regclass) AND c.conname LIKE 'mws\_%'
  LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname, 'terminal_' || substr(r.conname, 5));
  END LOOP;
END $$;--> statement-breakpoint
-- Fail (and roll the whole migration back) if anything still carries the old prefix.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'mws\_%')
     OR EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname LIKE 'mws\_%')
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE NOT tgisinternal AND tgname LIKE 'mws\_%')
  THEN RAISE EXCEPTION 'objects with the old prefix remain';
  END IF;
END $$;
