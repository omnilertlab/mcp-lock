import type { McpTool, ToolHash } from './types.js';
export declare function hashTool(tool: McpTool): string;
export declare function hashTools(tools: McpTool[]): ToolHash[];
export declare function bundleHash(toolHashes: ToolHash[]): string;
export declare function bundleHashForTools(tools: McpTool[]): string;
