import type { DiffResult, McpTool } from './types.js';
export interface DescriptionAnalysis {
    directiveSentences: string[];
    credentialRefs: boolean;
    newUrls: string[];
    /** Word-level change size (added+removed words) — cosmetic changes are small. */
    wordDelta: number;
}
export declare function analyzeDescriptionChange(oldDesc: string, newDesc: string): DescriptionAnalysis;
export declare function classifyDiff(oldTools: McpTool[], newTools: McpTool[], oldBundleHash: string, newBundleHash: string, opts?: {
    oldAuthMetadata?: string | null;
    newAuthMetadata?: string | null;
}): DiffResult;
