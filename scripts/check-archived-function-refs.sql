-- Read-only check for db/held/0165_drop_personal_tables.sql.
-- Run on the ISOLATED DEV database only, never on production. It only selects.
-- Lists every public function whose source text names an archived table. Each row is
-- a function to recheck by hand before 0165 is applied.
--
-- Run: psql -v ON_ERROR_STOP=1 -d <dev database> -f scripts/check-archived-function-refs.sql

select p.oid::regprocedure as function_signature
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.prosrc ~* '\m(screening_decisions|reading_list_items|annotation_pins|annotation_quotation_types|paper_locus_anchors|paper_field_values|paper_tags|paper_relations|reader_annotations|citation_alert_tracks|ai_audit_records|project_integrations|library_pins|log_entries|vault_pages|report_sections|paper_field_defs|tags|ai_proposals|reading_lists|papers)\M'
order by 1;
