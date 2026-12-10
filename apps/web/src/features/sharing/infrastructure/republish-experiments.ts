/**
 * Puts a shared experiment's snapshot again after each write to the run (0.9.12),
 * so the people it is shared with read it as saved. The republish runs after the
 * write and never fails it: a relay that is down is only logged.
 */
import type { IExperimentManager, IExperimentRepository } from "@weaveforge/core";

type ExperimentRepository = IExperimentRepository & IExperimentManager;

export function republishExperiments(
  inner: ExperimentRepository,
  republish: (id: string) => Promise<void>,
  warn: (error: unknown) => void,
): ExperimentRepository {
  const after = <T>(id: string, value: T): T => {
    republish(id).catch(warn);
    return value;
  };
  return {
    getById: (id) => inner.getById(id),
    list: (filter) => inner.list(filter),
    delete: (id) => inner.delete(id),
    remove: (id) => inner.remove(id),
    save: async (e, seen) => after(e.id, await inner.save(e, seen)),
    patch: async (id, fields) => after(id, await inner.patch(id, fields)),
    add: async (input) => {
      const created = await inner.add(input);
      return after(created.id, created);
    },
    setStatus: async (id, status) => after(id, await inner.setStatus(id, status)),
    recordMetrics: async (id, metrics) => after(id, await inner.recordMetrics(id, metrics)),
    addArtifacts: async (id, entries) => after(id, await inner.addArtifacts(id, entries)),
    setResultNote: async (id, note, base) => after(id, await inner.setResultNote(id, note, base)),
  };
}
