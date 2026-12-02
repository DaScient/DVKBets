import { Worker } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArenaSimulationSummary, ClaimAuditRow, TelemetryFrame } from '../../src/lib/rl/types.ts';
import type { AgentPolicyState } from '../../src/lib/rl/personas.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface WorkerOffThreadResult {
  summary: ArenaSimulationSummary;
  learnedPolicies: Record<string, AgentPolicyState>;
  auditRowsByAgent: Record<string, ClaimAuditRow[]>;
}

export function runArenaSimulationOffThread(options: any): Promise<WorkerOffThreadResult> {
  return new Promise((resolve, reject) => {
    const arenaEnginePath = JSON.stringify(path.resolve(__dirname, 'arenaEngine.ts'));
    const workerScript = `
      const { workerData, parentPort } = require('worker_threads');
      require('tsx/cjs');
      const { RlArenaEngine } = require(${arenaEnginePath});
      
      async function run() {
        try {
          const engine = new RlArenaEngine();
          if (workerData.emitTelemetry !== false) {
            engine.subscribeTelemetry((frame) => {
              parentPort.postMessage({ type: 'telemetry', frame });
            });
          }

          const summary = engine.runArenaSimulationSync(workerData);
          
          const learned = {};
          for (const [key, val] of engine.learnedPolicies.entries()) {
            learned[key] = val;
          }

          const auditRows = {};
          const cacheKey = engine.cacheKey(
            workerData.sport ?? 'NBA',
            workerData.scenario ?? 'BALANCED_ECOLOGY',
            workerData.rewardObjective ?? 'LOG_WEALTH_KELLY'
          );
          const cached = engine.cachedSummaries.get(cacheKey);
          if (cached && cached.auditRowsByAgent) {
            for (const [agentId, rows] of cached.auditRowsByAgent.entries()) {
              auditRows[agentId] = rows;
            }
          }
          
          parentPort.postMessage({
            ok: true,
            result: {
              summary,
              learnedPolicies: learned,
              auditRowsByAgent: auditRows
            }
          });
        } catch (err) {
          parentPort.postMessage({
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }
      run();
    `;

    try {
      const worker = new Worker(workerScript, {
        eval: true,
        workerData: options,
        env: process.env,
      });

      worker.on('message', (msg: any) => {
        if (msg.type === 'telemetry') {
          if (typeof options?.onTelemetry === 'function') {
            options.onTelemetry(msg.frame as TelemetryFrame);
          }
          return;
        }
        if (msg.ok) {
          resolve(msg.result as WorkerOffThreadResult);
        } else {
          reject(new Error(msg.error || 'Worker simulation failed'));
        }
      });

      worker.on('error', (err) => {
        reject(err);
      });

      worker.on('exit', (code) => {
        if (code !== 0) {
          reject(new Error(`Worker stopped with exit code ${code}`));
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}
