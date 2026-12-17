#!/usr/bin/env bash
# One-time prod repair after the #297 migration squash (merge commit eceb965).
# Edits prod's migration LEDGER only — no schema or data is touched.
#   1) the squashed baseline becomes 'applied'
#   2) every old migration version becomes 'reverted' (its file no longer exists)
# Run from the repo root with SUPABASE_DB_PASSWORD set (or --linked reading supabase/config).
# Verify at the end: supabase migration list shows exactly one row.
set -euo pipefail

: "${SUPABASE_DB_PASSWORD:?export SUPABASE_DB_PASSWORD first}"

echo '→ marking squashed baseline applied...'
supabase migration repair --status applied 20261216202645_baseline --linked

echo '→ marking 61 pre-squash versions reverted...'
supabase migration repair --status reverted 20260907175653_baseline --linked
supabase migration repair --status reverted 20260907181000_cron_jobs --linked
supabase migration repair --status reverted 20260907211000_backfill-doc-kinds --linked
supabase migration repair --status reverted 20260908213612_short_links_voice_lesson_reviews --linked
supabase migration repair --status reverted 20260915151047_abandoned_deathstrike --linked
supabase migration repair --status reverted 20260916020901_large_spot --linked
supabase migration repair --status reverted 20260916102845_majestic_blue_marvel --linked
supabase migration repair --status reverted 20260916125013_open_oracle --linked
supabase migration repair --status reverted 20260917023009_productive_cable --linked
supabase migration repair --status reverted 20260917161200_spotty_punisher --linked
supabase migration repair --status reverted 20260922124740_talented_masked_marvel --linked
supabase migration repair --status reverted 20260922134858_misty_photon --linked
supabase migration repair --status reverted 20260922140446_round_nocturne --linked
supabase migration repair --status reverted 20260922212813_cold_scarecrow --linked
supabase migration repair --status reverted 20260926222602_pink_star_brand --linked
supabase migration repair --status reverted 20260927170059_slim_freak --linked
supabase migration repair --status reverted 20260927170116_jittery_sasquatch --linked
supabase migration repair --status reverted 20260927170124_videos_backfill --linked
supabase migration repair --status reverted 20260927170140_omniscient_zombie --linked
supabase migration repair --status reverted 20260929201749_noisy_gunslinger --linked
supabase migration repair --status reverted 20261005180320_smooth_silver_fox --linked
supabase migration repair --status reverted 20261022083348_mysterious_starjammers --linked
supabase migration repair --status reverted 20261109171404_sweet_speed --linked
supabase migration repair --status reverted 20261111180511_material_epoch --linked
supabase migration repair --status reverted 20261111195246_flaky_kat_farrell --linked
supabase migration repair --status reverted 20261113145229_lucky_firebrand --linked
supabase migration repair --status reverted 20261113162452_gigantic_bloodscream --linked
supabase migration repair --status reverted 20261117160513_material_stark_industries --linked
supabase migration repair --status reverted 20261117161038_woozy_paper_doll --linked
supabase migration repair --status reverted 20261117190959_dapper_archangel --linked
supabase migration repair --status reverted 20261117200445_flowery_avengers --linked
supabase migration repair --status reverted 20261117212758_swift_guardian --linked
supabase migration repair --status reverted 20261118010009_nervous_dreaming_celestial --linked
supabase migration repair --status reverted 20261118145812_flawless_wendigo --linked
supabase migration repair --status reverted 20261118145824_deliverable_number_backfill --linked
supabase migration repair --status reverted 20261118192249_reviewer_pr_reviews --linked
supabase migration repair --status reverted 20261120151935_dusty_goblin_queen --linked
supabase migration repair --status reverted 20261120172049_talented_corsair --linked
supabase migration repair --status reverted 20261120214741_whole_shinko_yamashiro --linked
supabase migration repair --status reverted 20261120224543_red_marauders --linked
supabase migration repair --status reverted 20261127220846_late_human_cannonball --linked
supabase migration repair --status reverted 20261127221014_open_exiles --linked
supabase migration repair --status reverted 20261128033350_slim_wolfsbane --linked
supabase migration repair --status reverted 20261130161233_colossal_ben_grimm --linked
supabase migration repair --status reverted 20261130214126_yummy_manta --linked
supabase migration repair --status reverted 20261201145120_optimal_obadiah_stane --linked
supabase migration repair --status reverted 20261201194310_sloppy_night_thrasher --linked
supabase migration repair --status reverted 20261201201842_light_shadowcat --linked
supabase migration repair --status reverted 20261203155359_thankful_owl --linked
supabase migration repair --status reverted 20261203165525_rich_dreaming_celestial --linked
supabase migration repair --status reverted 20261203170331_nebulous_kingpin --linked
supabase migration repair --status reverted 20261203231055_spicy_thor --linked
supabase migration repair --status reverted 20261207011819_quiet_cardiac --linked
supabase migration repair --status reverted 20261208165834_strong_karnak --linked
supabase migration repair --status reverted 20261208203123_orange_songbird --linked
supabase migration repair --status reverted 20261208231733_blushing_toro --linked
supabase migration repair --status reverted 20261209001413_flashy_inhumans --linked
supabase migration repair --status reverted 20261209151246_certain_young_avengers --linked
supabase migration repair --status reverted 20261211210928_clammy_forgotten_one --linked
supabase migration repair --status reverted 20261216141444_classy_steel_serpent --linked
supabase migration repair --status reverted 20261216142431_fair_aaron_stack --linked

echo '→ verifying: expect exactly ONE row (20261216202645_baseline)...'
supabase migration list

echo 'Done. Next db-drift CI run on main should go green.'
