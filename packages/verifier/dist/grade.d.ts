/**
 * Transparent A+ to F trust grading.
 *
 * Rubric (100 points total, all derived from the live probe + history):
 * - Protocol Conformance ......... 30
 *     valid JSON-RPC 2.0 initialize + tools/list ....... 10
 *     clean 202/200 on notifications/initialized ....... 5
 *     HTTPS/TLS endpoint ............................... 5
 *     valid JSON Schema in every tool's inputSchema .... 10
 * - Schema Stability & Integrity .. 35
 *     deterministic, parseable schema (baseline clean) . 10
 *     no directive anomalies in any description/schema . 15
 *     no silent high-priority drift events on record ... 10
 * - Auth & Governance Hygiene ..... 20
 *     OAuth protected-resource metadata present ........ 8
 *     public documentation URL (websiteUrl) ............ 6
 *     source repository link discoverable .............. 6
 * - Availability & Latency ........ 15
 *     handshake succeeded .............................. 8
 *     latency < 1s ..................................... 4 (< 3s: 2, else 0)
 *     rolling 30-day uptime — placeholder 3 pts, awarded
 *     in full until 30 days of history exists .......... 3
 *
 * Letter bands: A+ >=95, A >=90, A- >=85, B+ >=80, B >=75, B- >=70,
 * C+ >=65, C >=60, C- >=55, D >=45, F <45.
 */
import type { Grade, ProbeResult } from './types.js';
export interface GradeInputs {
    probe: ProbeResult;
    /** Public documentation URL, if known (registry websiteUrl). */
    websiteUrl?: string | null;
    /** Whether a source repository link is discoverable (registry repoUrl / websiteUrl host github/gitlab). */
    hasRepoLink?: boolean;
    /** Count of HIGH_PRIORITY_DIRECTIVE_DRIFT events on record for this server. */
    highDriftEvents?: number;
}
export declare function gradeServer(input: GradeInputs): Grade;
