import { analyzeDescriptionChange } from './diff.js';
function letterFor(score) {
    if (score >= 95)
        return 'A+';
    if (score >= 90)
        return 'A';
    if (score >= 85)
        return 'A-';
    if (score >= 80)
        return 'B+';
    if (score >= 75)
        return 'B';
    if (score >= 70)
        return 'B-';
    if (score >= 65)
        return 'C+';
    if (score >= 60)
        return 'C';
    if (score >= 55)
        return 'C-';
    if (score >= 45)
        return 'D';
    return 'F';
}
function hasValidJsonSchema(tool) {
    const s = tool.inputSchema;
    if (s === undefined)
        return true; // no schema declared is not invalid
    if (typeof s !== 'object' || s === null || Array.isArray(s))
        return false;
    const rec = s;
    return rec.type === 'object' || typeof rec.$schema === 'string' || 'properties' in rec;
}
export function gradeServer(input) {
    const { probe } = input;
    const notes = [];
    const breakdown = {
        protocolConformance: 0,
        schemaStability: 0,
        authGovernance: 0,
        availabilityLatency: 0,
    };
    // --- Protocol Conformance /30 ---
    if (probe.ok) {
        breakdown.protocolConformance += 10;
    }
    else {
        notes.push('Handshake failed: no valid JSON-RPC 2.0 initialize/tools/list.');
    }
    if (probe.notificationsAcked)
        breakdown.protocolConformance += 5;
    else
        notes.push('notifications/initialized was not cleanly acknowledged (expected 202/200).');
    if (probe.https)
        breakdown.protocolConformance += 5;
    else
        notes.push('Endpoint is not HTTPS.');
    if (probe.ok && probe.tools.length > 0) {
        const valid = probe.tools.filter(hasValidJsonSchema).length;
        breakdown.protocolConformance += Math.round((valid / probe.tools.length) * 10);
        if (valid < probe.tools.length)
            notes.push(`${probe.tools.length - valid} tool(s) have an invalid inputSchema.`);
    }
    else if (probe.ok) {
        notes.push('Server exposes zero tools.');
    }
    // --- Schema Stability & Integrity /35 ---
    if (probe.ok)
        breakdown.schemaStability += 10;
    let directiveHits = 0;
    for (const tool of probe.tools) {
        const desc = tool.description ?? '';
        if (!desc)
            continue;
        const a = analyzeDescriptionChange('', desc);
        if (a.directiveSentences.length > 0 || a.credentialRefs)
            directiveHits++;
    }
    if (directiveHits === 0) {
        breakdown.schemaStability += 15;
    }
    else {
        notes.push(`${directiveHits} tool description(s) contain directive/credential anomalies.`);
    }
    const highDrift = input.highDriftEvents ?? 0;
    if (highDrift === 0)
        breakdown.schemaStability += 10;
    else
        notes.push(`${highDrift} high-priority drift event(s) on record.`);
    // --- Auth & Governance /20 ---
    if (probe.oauthProtectedResource === true)
        breakdown.authGovernance += 8;
    else if (probe.oauthProtectedResource === false)
        notes.push('No /.well-known/oauth-protected-resource metadata.');
    else
        notes.push('OAuth protected-resource metadata unreachable (unknown).');
    if (input.websiteUrl)
        breakdown.authGovernance += 6;
    else
        notes.push('No public documentation URL on record.');
    if (input.hasRepoLink)
        breakdown.authGovernance += 6;
    else
        notes.push('No source repository link discoverable.');
    // --- Availability & Latency /15 ---
    if (probe.ok)
        breakdown.availabilityLatency += 8;
    if (probe.ok && probe.latencyMs < 1000)
        breakdown.availabilityLatency += 4;
    else if (probe.ok && probe.latencyMs < 3000)
        breakdown.availabilityLatency += 2;
    else if (probe.ok)
        notes.push(`Handshake latency ${probe.latencyMs}ms is slow (>=3s).`);
    breakdown.availabilityLatency += 3; // 30-day uptime placeholder until history exists
    notes.push('30-day uptime: no history yet — 3/3 placeholder points awarded.');
    const score = breakdown.protocolConformance +
        breakdown.schemaStability +
        breakdown.authGovernance +
        breakdown.availabilityLatency;
    return { letter: letterFor(score), score, breakdown, notes };
}
//# sourceMappingURL=grade.js.map