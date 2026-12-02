# Batches Utils

## Overview
Pure, Firebase-free utility functions for the `batches` feature handling member identity normalization and doc IDs (`memberIdentity.ts`), recognition code generation/mode inference/validation (`codeGenerator.ts`), shared scraper verification pool and re-verification transitions (`scraperVerificationPool.ts`), deterministic merge deduplication (`memberMerge.ts`), Scout hierarchy matching/classification, full-name splitting, unit inference, and read-time multi-territory projections (`batchTerritorial.ts`).

## Interface
- `[memberIdentity.ts:isGenericIdentity]`, `[memberIdentity.ts:hasInvalidDocPathChars]`, `[memberIdentity.ts:normalizeCedula]`, `[memberIdentity.ts:isSameIdentity]`, `[memberIdentity.ts:getMemberDocId]` — Canonical cédula normalization, `/` path-safety check, generic placeholder detection, and deterministic Firestore member document ID resolution.
- `[codeGenerator.ts:AUTO_CODE_PATTERN]`, `[codeGenerator.ts:LEGACY_AUTO_CODE_PATTERN]`, `[codeGenerator.ts:generateRecognitionCode]`, `[codeGenerator.ts:inferBatchCodeMode]`, `[codeGenerator.ts:generateUniqueRecognitionCode]`, `[codeGenerator.ts:validateManualRecognitionCode]`, `[codeGenerator.ts:assignBatchRecognitionCodes]` — Recognition code generation, `auto`/`manual` mode inference (with legacy 4-digit/`EXC` support), unique code minting, and manual code validation.
- `[scraperVerificationPool.ts:VERIFICATION_POOL_CONCURRENCY]`, `[scraperVerificationPool.ts:VerificationProgress]`, `[scraperVerificationPool.ts:InitialMemberHierarchy]`, `[scraperVerificationPool.ts:buildUnregisteredMemberRecord]`, `[scraperVerificationPool.ts:buildScrapedMemberRecord]`, `[scraperVerificationPool.ts:RunVerificationPoolOptions]`, `[scraperVerificationPool.ts:runVerificationPool]`, `[scraperVerificationPool.ts:ReverificationOutcomeKind]`, `[scraperVerificationPool.ts:ReverificationOutcome]`, `[scraperVerificationPool.ts:isReverifiableMember]`, `[scraperVerificationPool.ts:applyReverificationResult]` — Pure probe-first 4-worker pool with injected abort/cancellation checks, scraped/unregistered record builders, and post-emission re-verification state transitions.
- `[memberMerge.ts:BatchMemberSourceEntry]`, `[memberMerge.ts:CrossIdentityCodeConflict]`, `[memberMerge.ts:SurvivingMemberEntry]`, `[memberMerge.ts:MergedMembersResolution]`, `[memberMerge.ts:findCrossIdentityCodeConflicts]`, `[memberMerge.ts:deduplicateMergedMembers]` — Deterministic duplicate-cédula merge resolution (`active > exceptional > pending`, newest `created_at`, highest numeric `batch.id`, same-tier code inheritance, generic doc-ID suffixing) and cross-identity duplicate manual-code detection.
- [hierarchyMatcher.ts:MatchedHierarchy] Interface representing matched region, district, and group IDs and names.
- [hierarchyMatcher.ts:normalizeScoutName] Normalizes strings by uppercasing, stripping diacritics/punctuation, and collapsing whitespace.
- [hierarchyMatcher.ts:matchHierarchy] Maps raw region, district, and group strings/UUIDs to canonical `hierarchy.json` entries.
- [hierarchyMatcher.ts:classifyScoutUnitAndType] Classifies a scraped member record into `{ unit: ScoutUnit; member_type: 'young' | 'adult' }`.
- [nameHelper.ts:splitFullName] Splits a full name string into `{ first_names, last_names }`.
- [unitInference.ts:filterStep2MembersByHierarchy] Filters members to those whose `district_id` belongs to `regionDistricts`.
- [unitInference.ts:YouthScoutUnit] Union type `'manada' | 'tropa' | 'caminantes' | 'clan'`.
- [unitInference.ts:parseBirthDate] Parses `'YYYY-MM-DD'`, `'DD/MM/YYYY'`, `'DD-MM-YYYY'`, or ISO birth date strings into `Date | null`.
- [unitInference.ts:calculateAge] Computes whole-year age from a birth date string.
- [unitInference.ts:inferYouthUnitByAge] Maps a numeric age (or `null`) to a `ScoutUnit`.
- [unitInference.ts:inferUnitByAge] Alias for `inferYouthUnitByAge`.
- [unitInference.ts:InferredUnitResult] Result type `{ inferredUnit?: ScoutUnit; isAdultCandidate: boolean }`.
- [unitInference.ts:resolveMemberYouthUnitOrAdult] Determines whether a `ScoutMember` is an adult candidate or has a direct youth unit.
- [unitInference.ts:computeBatchModeUnit] Computes the most frequent youth unit in a batch, returning `'institucional'` on ties or empty input.
- [unitInference.ts:inferMemberUnit] Resolves a single member's unit using existing assignment, adult candidacy, and batch mode unit.
- [unitInference.ts:inferBatchMemberUnits] Normalizes and infers units across a `ScoutMember[]` batch according to `unitScope` and batch mode rules.
- [batchTerritorial.ts:TerritorialTokenKind], [batchTerritorial.ts:TerritorialToken], [batchTerritorial.ts:CompletenessStatus], [batchTerritorial.ts:BatchListCompletenessStatus], [batchTerritorial.ts:BatchTerritorialProjection], [batchTerritorial.ts:LegacyBatchFallbackProjection], [batchTerritorial.ts:TerritorialBreakdownItem], [batchTerritorial.ts:BatchTerritorialBreakdown] Types for denormalized summary hydration, legacy fallback, read-time batch territorial pills, completeness state, and `BatchDetail` breakdown.
- [batchTerritorial.ts:deriveBatchSummary] Derives label-free `BatchSummary` (`version: 1`, `member_count`, `pending_count`, `eligible_count`, `region_keys`, `district_keys`, `group_keys`) persisted on `batches/{id}` across all write paths and verified 1:1 against `scripts/backfill-batch-summaries.mjs`.
- [batchTerritorial.ts:hydrateBatchProjectionFromSummary] Hydrates a count-agnostic `BatchTerritorialProjection` from `BatchSummary` using bundled `hierarchy.json` labels with 0 `scout_members` reads.
- [batchTerritorial.ts:buildLegacyBatchFallbackProjection] Builds a zero-read fallback projection (`hasSummary: false`, `memberCount: null`, `eligibleCount: null`, `completenessStatus: 'unknown'` `"Sin calcular"`) for un-backfilled legacy batches.
- [batchTerritorial.ts:deriveBatchTerritorialProjection] Derives sorted `regionTokens`, `districtTokens`, `groupTokens`, `completenessStatus`, `completenessLabel`, `pendingCount`, `eligibleCount`, and `memberCount` for a batch from its `ScoutMember[]` slice and `HierarchyLookup`.
- [batchTerritorial.ts:consolidateMergedGroupTokens] Consolidates `TerritorialToken[][]` across one or more batches into a comma-joined label (returning joined `'id'` token labels when `idTokenMap.size > 0`, `'No scout'` only when `hasNoScoutToken && !hasNoneToken`, and `'No aplica'` otherwise).
- [batchTerritorial.ts:calculateBatchTerritorialBreakdown] Computes count-sorted `regions`, `districts`, `groups`, `noScoutCount`/`noScoutPercentage`, `ungroupedScoutCount`/`ungroupedScoutPercentage`, and `totalMembers` for `BatchTerritorialCard`.

## Invariants
- [codeGenerator.ts:generateRecognitionCode] Uses `crypto.getRandomValues` over the 32-character alphabet `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (excluding ambiguous `0`, `O`, `1`, `I`) and formats `${cleanPrefix}-${hash}` with trimmed uppercase prefix defaulting to `'REC'`.
- [codeGenerator.ts:assignBatchRecognitionCodes] In `'auto'` mode, generates unique codes per batch only for members with `status === 'active'` or `status === 'exceptional'`, sets `''` for other statuses or `'manual'` mode, and returns new member objects without mutating inputs.
- [hierarchyMatcher.ts:matchHierarchy] Ignores `id === 0` placeholder entries in `hierarchy.json`, prioritizes exact UUID or normalized-name matches before substring matching, and preserves raw input strings when no canonical match is found.
- [hierarchyMatcher.ts:classifyScoutUnitAndType] Evaluates `'no_scout'` before adult/unit rules; treats role/type keywords or `edad >= 21` as `'adult'`; and respects explicit youth branch names even for adult leaders.
- [nameHelper.ts:splitFullName] Splits trimmed whitespace-delimited tokens deterministically by token count (`>= 4` -> 2 first names; `3` -> 1 first name; `2` -> 1 first name; `< 2` -> raw `name` as `first_names` and `''` as `last_names`).
- [unitInference.ts:inferYouthUnitByAge] Maps `null` -> `'tropa'`, `< 11` -> `'manada'`, `<= 15` -> `'tropa'`, `<= 18` -> `'caminantes'`, `<= 21` -> `'clan'`, and `> 21` -> `'institucional'`.
- [unitInference.ts:computeBatchModeUnit] Returns `'institucional'` when youth unit counts are tied or zero.
- [unitInference.ts:inferMemberUnit] Preserves any existing `member.unit` other than `'institucional'` before falling back to `batchModeUnit` (for adults) or `inferredUnit ?? member.unit ?? 'tropa'`.
- [unitInference.ts:inferBatchMemberUnits] Overrides all member units to `unitScope` when `unitScope` is set and not `'mixed'`, forces `status: 'active'` whenever the resulting unit is `'no_scout'`, and returns new member objects without mutating inputs.
- [batchTerritorial.ts:deriveBatchTerritorialProjection] Delegates per-member resolution to `src/utils/memberHierarchy.ts:resolveMemberHierarchy`; counts `eligibleCount` (`status === 'active' || status === 'exceptional'`) alongside `pendingCount`; sorts positive ID tokens by `count` descending then `id` ascending; suppresses `'No aplica'` (`kind: 'none'`) in any column that has at least one positive ID or `'nacional'`/`'no_scout'` token; excludes `no_scout` members when computing mixed-batch territorial tokens unless all members are `no_scout`; and sets `completenessStatus` to `'empty'` (`0` members), `'pending'` (`pendingCount > 0`), or `'complete'`.
- [batchTerritorial.ts:calculateBatchTerritorialBreakdown] Computes all item percentages over `totalMembers` (`batchMembers.length`), attributes `isNationalInstitutional` members under `{ id: 'nacional', name: 'Nacional' }` in `regions`, and sorts breakdown items by `count` descending then Spanish `localeCompare`.

## Side Effects
- [codeGenerator.ts:generateRecognitionCode] Reads entropy from `crypto.getRandomValues`.

## Verification
- Run: `npm test -- --run`
