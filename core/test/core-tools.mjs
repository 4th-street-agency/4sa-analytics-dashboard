// The tools every install of the core has. A site may add tools of its own, so tests and the smoke check ask that
// every name here is listed once, never that the list is this long.
export const CORE_TOOLS = ['get_client', 'get_client_modules', 'search_queries', 'sync_gsc', 'list_gaps', 'get_gap', 'create_gap', 'update_gap', 'schedule_gap', 'list_calendar',
  'get_content_pipeline', 'push_to_notion', 'inspect_notion_database', 'get_brief', 'research_keywords', 'get_keyword_data', 'list_keyword_targets', 'reject_keyword_target',
  'refresh_keyword_targets', 'get_topic_map', 'suggest_competitors', 'get_war_room', 'add_competitors', 'remove_competitor', 'refresh_war_room', 'get_domain_authority', 'get_stored_authority',
  'refresh_domain_authority', 'get_site_health', 'run_site_audit', 'list_ai_citations', 'get_prompt_detail', 'add_target_prompts', 'update_target_prompt', 'delete_target_prompt', 'set_prompt_settings', 'run_ai_platform_prompts', 'find_platform_divergence',
  'list_alerts', 'get_client_content', 'index_client_site', 'list_audits', 'get_audit', 'create_audit', 'suggest_audit_prompts',
  'list_ab_tests', 'get_ab_test', 'create_ab_test', 'update_ab_test', 'start_ab_test', 'stop_ab_test', 'declare_ab_winner', 'delete_ab_draft', 'get_heatmap', 'get_traffic', 'list_leads', 'get_lead_entries',
  'list_review_comments', 'resolve_review_comment', 'list_review_queue', 'queue_page_for_review', 'remove_from_review_queue'];

/** What is wrong with a tool list: core names missing, and names listed twice. Empty lists mean it is fine. */
export function coreToolProblems(names) {
  const seen = new Set(), twice = new Set();
  for (const n of names) { if (seen.has(n)) twice.add(n); seen.add(n); }
  return { missing: CORE_TOOLS.filter(n => !seen.has(n)), twice: [...twice] };
}
