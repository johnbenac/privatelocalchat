// Reopen admitted local evidence through the package verifier. Package entry IDs
// are local to the admitted individual and version, never encounter event IDs.
import { tupleDigest } from '../encounters/records.mjs';
import { reportAttribution } from './attribution.mjs';

export function createPackageReports({ list, open }) {
  return async (thread, receiver, policy) => {
    if (thread.temporary || thread.mind || !Object.values(policy.handleMap ?? {}).includes(receiver)) {
      return { entries: [], current: () => true };
    }

    const listed = list();
    const entries = [], sources = new Map();
    for (const record of listed.ok ? listed.records : []) {
      if (record.capabilities.evidence !== 'retained-structured') continue;
      const found = await open(record.individualId);
      if (!found.ok || found.record.recordVersion !== record.recordVersion) continue;
      const scope = [record.individualId, String(record.recordVersion), found.record.source.root];
      const entryId = id => 'package-report:' + tupleDigest(...scope, id);
      const run = found.candidate.structured.evidence.flatMap(aspect => aspect.value.entries ?? []);
      for (const report of run) {
        if (!reportAttribution(report).usable) continue;
        const id = entryId(report.id);
        entries.push({ ...report, id, packageRoot: found.record.source.root, sourceEntry: report.id,
          ...(report.derivedFrom && { derivedFrom: report.derivedFrom.map(entryId) }) });
        sources.set(id, record);
      }
    }
    return { entries, current(ids) {
      const latest = list();
      if (!latest.ok) return false;
      const versions = new Map(latest.records.map(record => [record.individualId, record.recordVersion]));
      return ids.every(id => {
        const source = sources.get(id);
        return source && versions.get(source.individualId) === source.recordVersion;
      });
    } };
  };
}
