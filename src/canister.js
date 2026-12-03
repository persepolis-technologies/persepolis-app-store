import { Actor, HttpAgent } from "@icp-sdk/core/agent";
import { IDL } from "@icp-sdk/core/candid";
import { explainSubmitError, nsToIso, variantName } from "./format.js";

const ReportProblem = IDL.Variant({
  addressTooLong: IDL.Null,
  difficultyTooHigh: IDL.Null,
  duplicateMiner: IDL.Null,
  emptyAddress: IDL.Null,
  emptyName: IDL.Null,
  hashrateTooHigh: IDL.Null,
  invalidAddress: IDL.Null,
  invalidName: IDL.Null,
  invalidSession: IDL.Null,
  invalidUserAgent: IDL.Null,
  nameTooLong: IDL.Null,
  negativeSession: IDL.Null,
  sessionInFuture: IDL.Null,
  sessionTooLong: IDL.Null,
  sessionTooOld: IDL.Null,
  userAgentTooLong: IDL.Null,
});

const SubmitError = IDL.Variant({
  anonymous: IDL.Null,
  canisterPaused: IDL.Null,
  emptyBatch: IDL.Null,
  invalidReport: IDL.Record({ index: IDL.Nat, problem: ReportProblem }),
  minerPaused: IDL.Record({ index: IDL.Nat }),
  notOwner: IDL.Record({ index: IDL.Nat }),
  tooManyReports: IDL.Null,
});

const SubmitResult = IDL.Variant({
  ok: IDL.Record({ accepted: IDL.Nat, at: IDL.Int }),
  err: SubmitError,
});

const MinerView = IDL.Record({
  active: IDL.Bool,
  bestDifficulty: IDL.Nat,
  btcAddress: IDL.Text,
  firstSeen: IDL.Int,
  hashrateHs: IDL.Nat,
  lastSeen: IDL.Int,
  name: IDL.Text,
  owner: IDL.Principal,
  paused: IDL.Bool,
  sessionId: IDL.Opt(IDL.Text),
  sessionStartedAt: IDL.Opt(IDL.Int),
  userAgent: IDL.Opt(IDL.Text),
});

const PoolStats = IDL.Record({
  activeMinerCount: IDL.Nat,
  addressCount: IDL.Nat,
  asOf: IDL.Int,
  minerCount: IDL.Nat,
  paused: IDL.Bool,
  totalHashrateHs: IDL.Nat,
});

const Report = IDL.Record({
  bestDifficulty: IDL.Nat,
  btcAddress: IDL.Text,
  hashrateHs: IDL.Nat,
  name: IDL.Text,
  sessionId: IDL.Opt(IDL.Text),
  sessionStartedAt: IDL.Opt(IDL.Int),
  userAgent: IDL.Opt(IDL.Text),
});

const idlFactory = ({ IDL: interfaceFactory }) => {
  void interfaceFactory;
  return IDL.Service({
    getMiner: IDL.Func([IDL.Text, IDL.Text], [IDL.Opt(MinerView)], ["query"]),
    poolStats: IDL.Func([], [PoolStats], ["query"]),
    submitReports: IDL.Func([IDL.Vec(Report)], [SubmitResult], []),
  });
};

function optText(value) {
  if (Array.isArray(value)) return value.length === 1 && typeof value[0] === "string" ? value[0] : null;
  return typeof value === "string" ? value : null;
}

export async function createCanisterClient({ identity, canisterId, host, fetchImpl = fetch }) {
  const agent = await HttpAgent.create({
    host,
    identity,
    fetch: fetchImpl,
    // poolStats is a public liveness check. The push itself is a certified update.
    verifyQuerySignatures: false,
    shouldFetchRootKey: false,
  });
  const actor = Actor.createActor(idlFactory, { agent, canisterId });
  const principal = identity.getPrincipal().toText();

  return {
    principal,
    async poolStats() {
      const stats = await actor.poolStats();
      return {
        paused: Boolean(stats.paused),
        minerCount: stats.minerCount.toString(),
        activeMinerCount: stats.activeMinerCount.toString(),
        totalHashrateHs: stats.totalHashrateHs.toString(),
        asOf: nsToIso(stats.asOf),
      };
    },
    async submitReports(reports) {
      const result = await actor.submitReports(reports);
      if (variantName(result) === "ok") {
        return {
          ok: true,
          accepted: Number(result.ok.accepted),
          at: nsToIso(result.ok.at),
        };
      }
      return {
        ok: false,
        error: result.err,
        message: explainSubmitError(result.err, reports),
      };
    },
    async getMiner(btcAddress, name) {
      const miner = await actor.getMiner(btcAddress, name);
      const value = Array.isArray(miner) ? miner[0] : miner;
      if (!value) return null;
      return {
        btcAddress: value.btcAddress,
        name: value.name,
        owner: value.owner?.toText?.() ?? String(value.owner),
        hashrateHs: value.hashrateHs.toString(),
        active: Boolean(value.active),
        paused: Boolean(value.paused),
        lastSeen: nsToIso(value.lastSeen),
        userAgent: optText(value.userAgent),
      };
    },
  };
}
