// @effect-diagnostics nodeBuiltinImport:off globalJsonInEffect:off preferSchemaOverJson:off
import * as NodeHttp from "node:http";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { connectorSecret, credentialOf, layerWith as connectorsWith } from "./Connectors.ts";
import { TessayaHousehold } from "./TessayaHousehold.ts";
import {
  COACH,
  debriefLine,
  layer as interviewLayer,
  pickJob,
  TessayaInterview,
  type InterviewActor,
} from "./TessayaInterview.ts";
import { type RecordAppend, TessayaRecordService } from "./TessayaRecordService.ts";
import { TurnLiveContext } from "./TurnLiveContext.ts";

const TOKEN = "coach_test_token";
const WORKER = "worker-7";

/**
 * The coach's MCP as its capabilities answer (interview.home, mock_start, mock_say, mock_get, mock_end): bearer and
 * worker header checked, the answer marked at once, the interviewer's next line pending for one read, the third
 * answer closing the round.
 */
const startCoach = () => {
  const calls: Array<{ name: string; args: Record<string, any> }> = [];
  const round = {
    roundId: "11111111-1111-4111-8111-111111111111",
    applicationId: "",
    roundNo: 1,
    difficulty: "standard",
    status: "open",
    turns: [] as Array<Record<string, unknown>>,
    replyStatus: "none",
    replyError: null as string | null,
    createdAt: "2026-12-08T00:00:00.000Z",
    updatedAt: "2026-12-08T00:00:00.000Z",
  };
  let pendingReads = 0;
  let lastKey = "";
  const answer = (name: string, args: Record<string, any>) => {
    calls.push({ name, args });
    switch (name) {
      case "interview_home":
        return {
          knowledge: { factsChars: 1, courseChars: 1, payMarkets: [], updatedAt: null },
          applications: ["Northwind", "Globex", "Initech"].map((company, i) => ({
            applicationId: `a${i}`,
            company,
            roleTitle: "Senior Engineer",
            level: "senior",
            briefingStatus: "ready",
            rounds: 0,
            bestScore: null,
            createdAt: "2026-12-01T00:00:00.000Z",
          })),
        };
      case "interview_mock_start":
        round.applicationId = args["applicationId"];
        round.turns = [
          { who: "interviewer", text: "Tell me about a system you scaled.", at: "t0" },
        ];
        return { round };
      case "interview_mock_say": {
        if (args["idempotencyKey"] === lastKey) return { round };
        lastKey = args["idempotencyKey"];
        round.turns.push({
          who: "you",
          text: args["text"],
          at: "t",
          score: {
            score: 72,
            checks: [
              { id: "specifics", label: "Numbers", status: "weak", points: 5, max: 25, note: "" },
              {
                id: "structure",
                label: "Structure",
                status: "good",
                points: 20,
                max: 20,
                note: "",
              },
            ],
            fix: "Give one number from your facts.",
          },
        });
        round.replyStatus = "pending";
        pendingReads = 1;
        return { round };
      }
      case "interview_mock_get":
        if (round.replyStatus === "pending" && pendingReads-- <= 0) {
          const answers = round.turns.filter((t) => t["who"] === "you").length;
          round.turns.push(
            answers >= 3
              ? { who: "interviewer", text: "Thanks, that's all from me.", at: "t", ended: true }
              : { who: "interviewer", text: `Question ${answers + 1}: why this role?`, at: "t" },
          );
          round.replyStatus = "none";
        }
        return { round };
      case "interview_mock_end":
        round.status = "ended";
        round.replyStatus = "none";
        return { round };
      default:
        return null;
    }
  };
  const server = NodeHttp.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.headers.authorization !== `Bearer ${TOKEN}` || req.headers["x-worker"] !== WORKER) {
        res.writeHead(401).end(JSON.stringify({ error: "send the token and worker" }));
        return;
      }
      const msg = JSON.parse(body) as { id?: number; method: string; params?: any };
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const data =
        msg.method === "initialize" ? null : answer(msg.params.name, msg.params.arguments);
      const result =
        msg.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "coach" } }
          : data === null
            ? { isError: true, content: [{ type: "text", text: '{"message":"unknown tool"}' }] }
            : { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data };
      res
        .writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
    });
  });
  const url = new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`),
    ),
  );
  return { calls, url, close: () => server.close() };
};

const setup = () => {
  const coach = startCoach();
  const rows: RecordAppend[] = [];
  const lines: string[] = [];
  const removed: string[] = [];
  const secrets = Layer.unwrap(
    Effect.map(
      Effect.promise(() => coach.url),
      (url) =>
        Layer.succeed(
          ServerSecretStore,
          ServerSecretStore.of({
            get: (name) =>
              Effect.succeed(
                name === connectorSecret(COACH.id, "owner") && !removed.includes(name)
                  ? Option.some(
                      new TextEncoder().encode(
                        JSON.stringify({
                          url,
                          token: TOKEN,
                          workerHeader: "x-worker",
                          workerId: WORKER,
                          order: ["Initech", "Globex"],
                        }),
                      ),
                    )
                  : Option.none(),
              ),
            set: () => Effect.void,
            create: () => Effect.void,
            remove: (name) => Effect.sync(() => void removed.push(name)),
            getOrCreateRandom: () => Effect.die("unused"),
          }),
        ),
    ),
  );
  const record = Layer.succeed(TessayaRecordService, {
    append: (entry: RecordAppend) => Effect.sync(() => void rows.push(entry)),
  } as unknown as TessayaRecordService["Service"]);
  const household = Layer.succeed(TessayaHousehold, {
    homeOn: Effect.succeed(null),
  } as unknown as TessayaHousehold["Service"]);
  const live = Layer.succeed(TurnLiveContext, {
    inject: (l: { line: string }) => Effect.sync(() => void lines.push(l.line)),
    take: () => Effect.succeed(""),
  } as unknown as TurnLiveContext["Service"]);
  const layer = interviewLayer.pipe(
    Layer.provideMerge(connectorsWith([COACH])),
    Layer.provide(Layer.mergeAll(secrets, record, household, live)),
  );
  const run = <A>(body: (i: TessayaInterview["Service"]) => Effect.Effect<A>) =>
    Effect.flatMap(TessayaInterview, body).pipe(
      Effect.provide(layer),
      Effect.ensuring(Effect.sync(coach.close)),
    );
  return { run, calls: coach.calls, rows, lines };
};

const him = (said: string): InterviewActor => ({
  member: "owner",
  via: "Tessel",
  rehearsal: false,
  hisVoice: true,
  heard: true,
  said,
});

describe("TessayaInterview", () => {
  it("reads a credential as a bare token or its JSON, and refuses a field it does not know", () => {
    assert.deepStrictEqual(credentialOf("tok\n"), { token: "tok" });
    assert.deepStrictEqual(credentialOf('{"token":"t","workerId":"w"}'), {
      token: "t",
      workerId: "w",
    });
    assert.strictEqual(credentialOf('{"token":"t","admin":true}'), null);
    assert.strictEqual(credentialOf('{"url":"x"}'), null);
  });

  it("takes the job he names, else the first in his order", () => {
    const apps = ["Northwind", "Micro1", "Initech"].map((company) => ({
      applicationId: company,
      company,
      roleTitle: "Engineer",
    }));
    assert.strictEqual(pickJob(apps, ["Initech"], undefined).pick?.company, "Initech");
    assert.strictEqual(pickJob(apps, [], "micro one").pick?.company, "Micro1");
    assert.strictEqual(pickJob(apps, [], "Acme").pick, undefined);
  });

  it.live(
    "runs a mock end to end: his words sent as said, marks read, pause, repeat, and a debrief that keeps nothing",
    () => {
      const t = setup();
      return t.run((i) =>
        Effect.gen(function* () {
          // Voice ID gates the start: a voice not verified as his starts nothing.
          const unsure = yield* i.act({ ...him(""), hisVoice: false }, { op: "start" });
          assert.strictEqual(unsure.status, "refused");
          const guest = yield* i.act({ ...him(""), member: null }, { op: "start" });
          assert.strictEqual(guest.status, "refused");
          assert.strictEqual(t.calls.length, 0);

          const start = yield* i.act(him("interview me for globex"), {
            op: "start",
            job: "Globex",
          });
          assert.strictEqual(start.state, "asking");
          assert.include(start.say, "Tell me about a system you scaled.");
          assert.strictEqual(
            t.calls.find((c) => c.name === "interview_mock_start")?.args["applicationId"],
            "a1",
          );
          assert.isTrue(i.running("owner"));
          assert.isFalse(i.running(null));

          const said = "I moved forty services onto one queue and cut the bill by a third.";
          const first = yield* i.act(him(said), { op: "answer" });
          assert.strictEqual(first.state, "asking");
          assert.include(
            first.say,
            "72 out of 100. Weak on Numbers. Give one number from your facts.",
          );
          assert.include(first.say, "Question 2: why this role?");
          const sent = t.calls.find((c) => c.name === "interview_mock_say")!.args;
          assert.strictEqual(sent["text"], said);
          assert.match(String(sent["idempotencyKey"]), /^tessaya:say:/);

          // Paused, what he says is not an answer; carrying on asks the question again.
          assert.strictEqual((yield* i.act(him("hold on"), { op: "pause" })).state, "paused");
          const held = yield* i.act(him("the dog's at the door"), { op: "answer" });
          assert.strictEqual(held.status, "refused");
          const back = yield* i.act(him("carry on"), { op: "resume" });
          assert.strictEqual(back.say, "Question 2: why this role?");
          assert.strictEqual(
            (yield* i.act(him("repeat the question"), { op: "repeat" })).say,
            "Question 2: why this role?",
          );
          assert.strictEqual(t.calls.filter((c) => c.name === "interview_mock_say").length, 1);

          yield* i.act(him("Because I like queues."), { op: "answer" });
          // The third answer gets the interviewer's close: the round ends with her debrief.
          const last = yield* i.act(him("I'd start in a month."), { op: "answer" });
          assert.strictEqual(last.state, "ended");
          assert.include(last.say, "Thanks, that's all from me.");
          assert.include(last.say, "3 answers, averaging 72, best 72");
          assert.include(last.say, "numbers");
          assert.isFalse(i.running("owner"));
          // The turn that ended it is still the mock's (its debrief carries the marks); the next is ordinary talk.
          assert.isTrue(i.inMock("owner", "I'd start in a month."));
          assert.isFalse(i.inMock("owner", "what's the weather like?"));
          assert.isFalse(i.inMock(null, "I'd start in a month."));
          assert.strictEqual(t.calls.at(-1)?.name, "interview_mock_end");

          // Her Record has that a mock happened and each call, never his answers or the marks.
          const kept = JSON.stringify(t.rows);
          assert.notInclude(kept, "forty services");
          assert.notInclude(kept, "out of 100");
          assert.notInclude(kept, "averaging");
          assert.deepStrictEqual(
            t.rows.filter((r) => r.subject.startsWith("mock ")).map((r) => r.subject),
            ["mock started", "mock ended"],
          );
          assert.include(t.lines.at(-1) ?? "", "has ended");
          assert.include(t.lines[0] ?? "", 'op "answer"');
        }),
      );
    },
  );

  it.live("ends on his word with a debrief, and nothing runs once it is over", () => {
    const t = setup();
    return t.run((i) =>
      Effect.gen(function* () {
        // No job named: the first in his order.
        yield* i.act(him("interview me"), { op: "start" });
        assert.strictEqual(
          t.calls.find((c) => c.name === "interview_mock_start")?.args["applicationId"],
          "a2",
        );
        yield* i.act(him("Twelve years of backend work."), { op: "answer" });
        // A poll is not an action: waiting for the interviewer's line reads the round several times, one Record row.
        assert.isAbove(t.calls.filter((c) => c.name === "interview_mock_get").length, 1);
        assert.strictEqual(t.rows.filter((r) => r.subject === "read interview_mock_get").length, 1);
        const end = yield* i.act(him("end the interview"), { op: "end" });
        assert.strictEqual(end.state, "ended");
        assert.include(end.say, "1 answer, averaging 72");
        assert.strictEqual(
          (yield* i.act(him("and another thing"), { op: "answer" })).status,
          "refused",
        );
      }),
    );
  });

  it("a debrief with no marked answer says so", () => {
    assert.include(
      debriefLine(
        { roundId: "r", status: "ended", turns: [], replyStatus: "none", replyError: null },
        "Globex",
      ),
      "No answers were marked",
    );
  });
});
