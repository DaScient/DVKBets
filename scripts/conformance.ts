import { runAllVectors } from '../server/spec/runConformance.ts';

const report = runAllVectors();
const summary = {
  ok: report.ok,
  core: { vectors: report.core.vectors, passed: report.core.passed, failed: report.core.failed, divergence: report.core.divergences, invalid: report.core.invalid },
  fixture: { vectors: report.fixture.vectors, passed: report.fixture.passed, failed: report.fixture.failed },
  parity: report.parity.filter((entry) => entry.status !== 'pass').map((entry) => `${entry.id}:${entry.status}`),
  provenanceMissing: report.provenance.missing,
  provenanceUnreferenced: report.provenance.unreferenced,
};

console.log(JSON.stringify(summary, null, 1));
for (const failure of report.failures) {
  console.log(`FAIL ${failure.id}: ${JSON.stringify(failure.actual)} != ${JSON.stringify(failure.expected)} ${failure.note ?? ''}`);
}
process.exitCode = report.ok ? 0 : 1;
