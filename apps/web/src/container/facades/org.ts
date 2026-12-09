import type {
  IAccountProvisioner,
  IExperimentRepository,
  ILabSnapshotRepository,
  ILogEntryRepository,
  IMemberRepository,
  IMilestoneRepository,
  IReportSectionRepository,
  ISupervisionRepository,
  LogEntry,
  Member,
  Milestone,
  NewMemberInput,
  Role,
} from "@weaveforge/core";
import { typedCore } from "@/lib/rust-core";

export class OrgFacade {
  constructor(
    private readonly deps: {
      /** `assertCanCreate` is the Rust hierarchy gate over the signed-in member. */
      members: IMemberRepository & { assertCanCreate(role: string): Promise<void> };
      provisioner: IAccountProvisioner;
      supervision: ISupervisionRepository;
      labSnapshots: ILabSnapshotRepository;
      milestones: IMilestoneRepository;
      logs: ILogEntryRepository;
      experiments: IExperimentRepository;
      reportSections: IReportSectionRepository;
      /** Where a check-in also puts the plan and logbook for supervisors (relay builds, 0.9.12). */
      supervisionFeed?: {
        publish(input: { memberId: string; supervisorIds: readonly string[]; milestones: Milestone[]; logs: LogEntry[] }): Promise<void>;
      };
      /** Accepted AI suggestions in the active project; absent where there is no audit trail. */
      countAiAccepted?: () => Promise<number>;
    },
  ) {}

  loadProfile() {
    return this.deps.members.getMine().catch(() => null);
  }

  loadTeam() {
    return this.deps.members.listTeam().catch(() => [] as Member[]);
  }

  loadLab() {
    return this.deps.members.listLab().catch(() => [] as Member[]);
  }

  listDirectory() {
    return this.deps.members.listDirectory();
  }

  /**
   * Create an account beneath the signed-in user. The member is invited by email and
   * sets their own password, so none is taken here. The Rust core validates the input
   * and the hierarchy gate runs first; the server route re-checks the same rule.
   */
  async createMember(input: NewMemberInput): Promise<Member> {
    const { email, fullName, role, supervisorId } = typedCore().validateNewMember({
      email: input.email,
      fullName: input.fullName,
      role: input.role,
      supervisorId: input.supervisorId,
    });
    await this.deps.members.assertCanCreate(role);
    return this.deps.provisioner.createMember({ email, fullName, role: role as Role, supervisorId });
  }

  loadSupervisee(memberId: string) {
    return Promise.all([
      this.deps.supervision.listMilestones(memberId),
      this.deps.supervision.listLogs(memberId),
      this.deps.labSnapshots.listForMember(memberId),
    ]);
  }

  listMyLabSnapshots() {
    return this.deps.labSnapshots.listMine();
  }

  async publishLabSnapshot(input: { title: string; note?: string }) {
    const [milestones, logs, experiments, report, aiAssisted] = await Promise.all([
      this.deps.milestones.list(),
      this.deps.logs.list(),
      this.deps.experiments.list(),
      this.deps.reportSections.list(),
      // A missing count must not block publishing the rest.
      this.deps.countAiAccepted?.().catch(() => undefined),
    ]);
    const snapshot = await this.deps.labSnapshots.publish({
      title: input.title,
      note: input.note,
      content: typedCore().buildLabSnapshotContent({ milestones, logs, experiments, report, aiAssisted }),
    });
    // Best effort: the check-in itself is already saved.
    await this.publishSupervisionFeed(milestones, logs).catch(() => undefined);
    return snapshot;
  }

  /** Puts the plan and logbook where every supervisor above the signed-in member can read them. */
  private async publishSupervisionFeed(milestones: Milestone[], logs: LogEntry[]) {
    const feed = this.deps.supervisionFeed;
    if (!feed) return;
    const [me, lab] = await Promise.all([this.deps.members.getMine(), this.deps.members.listLab()]);
    if (!me) return;
    const supervisorIds: string[] = [];
    // The chain upwards; a cycle or a missing member ends it.
    for (let id = me.supervisorId; id && id !== me.id && !supervisorIds.includes(id); ) {
      supervisorIds.push(id);
      id = lab.find((m) => m.id === id)?.supervisorId;
    }
    await feed.publish({ memberId: me.id, supervisorIds, milestones, logs });
  }

  removeLabSnapshot(id: string) {
    return this.deps.labSnapshots.remove(id);
  }
}
