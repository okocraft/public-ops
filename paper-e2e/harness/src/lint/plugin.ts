// The paper-e2e lint plugin: rules for scenario files, run by oxlint (`paper-e2e check`). It has no
// runtime dependencies and reads the plan (TESTING.md) the CLI names in the settings.
import { basename } from "node:path";
import { loadPlan, type Plan } from "../plan.ts";

/** The part of an ESTree node that the rules read; every field is optional because the node type decides. */
interface Node {
  type: string;
  value?: unknown;
  name?: string;
  computed?: boolean;
  key?: Node;
  callee?: Node;
  object?: Node;
  property?: Node;
  arguments?: Node[];
  properties?: Node[];
  elements?: Node[];
  declaration?: Node;
  imported?: Node;
}
interface Context {
  filename: string;
  settings: { paperE2e?: { plan?: string | null } };
  report(report: { node: Node; message: string }): void;
}

const HARNESS_ASYNC = new Set([
  "step",
  "pause",
  "checkAbsent",
  "act",
  "settle",
  "waitUntil",
  "waitFor",
  "gather",
  "teleport",
  "say",
  "sayUntil",
  "helper",
  "tryJoin",
  "learnSound",
  "setBlock",
  "inWorld",
  "serverOf",
  "waitForCommand",
  "dig",
  "position",
  "players",
  "count",
  "permission",
  "grant",
  "revoke",
  "execute",
  "waitForServer",
  "join",
  "quit",
]);

/**
 * Asynchronous names that are also ordinary method names elsewhere (`Array#fill`, `RegExp`-style
 * `matches`, a `listen` of some other object): only a call on the environment or on a bot counts.
 */
const HARNESS_ASYNC_ON_ENV_OR_BOT = new Set([
  "fill",
  "give",
  "hold",
  "forceload",
  "setWorldBorder",
  "worldBorderSize",
  "listen",
  "matches",
  "waitForPlayerAt",
  "waitForBlock",
  "lookAt",
  "lookUp",
]);

/** `env`, `env.bot("Alice")`, or a variable named like a bot (`bot`, `alice`, `aliceBot`, `player`). */
function isEnvOrBot(receiver: Node | undefined): boolean {
  if (receiver?.type === "CallExpression") {
    return receiver.callee?.object?.name === "env" && receiver.callee?.property?.name === "bot";
  }
  const name = receiver?.name;
  return (
    name === "env" ||
    (name !== undefined && /^(bot|alice|bob|carol|dave|eve|player|\w*(Bot|Player))$/i.test(name))
  );
}

const plans = new Map<string, Plan | null>();

function planOf(context: Context): Plan | null {
  const file = context.settings.paperE2e?.plan;
  if (file === undefined || file === null) {
    return null;
  }
  if (!plans.has(file)) {
    plans.set(file, loadPlan(file));
  }
  return plans.get(file) ?? null;
}

function isScenarioFile(context: Context): boolean {
  return context.filename.endsWith(".scenario.ts");
}

function propertyNamed(object: Node, name: string): Node | undefined {
  return object.properties?.find(
    (property: Node) => property.type === "Property" && property.key?.name === name,
  );
}

function asNode(value: unknown): Node | undefined {
  return typeof value === "object" && value !== null && "type" in value
    ? (value as Node)
    : undefined;
}

/** The value expression of the property `name` of an object expression. */
function valueOf(object: Node, name: string): Node | undefined {
  return asNode(propertyNamed(object, name)?.value);
}

function stringLiteral(node: Node | undefined): string | undefined {
  return node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

/** `scenario({ id: "OP-001", ... })` or `proxyScenario(...)`: the object passed. */
function scenarioDefinition(node: Node): Node | undefined {
  const callee = node.callee?.name;
  const argument = node.arguments?.[0];
  return (callee === "scenario" || callee === "proxyScenario") &&
    argument?.type === "ObjectExpression"
    ? argument
    : undefined;
}

function isCheckCall(node: Node): boolean {
  return isTCall(node, "check") || isTCall(node, "unverified") || isTCall(node, "checkAbsent");
}

function isTCall(node: Node, method: string): boolean {
  return (
    node.callee?.type === "MemberExpression" &&
    node.callee.object?.name === "t" &&
    node.callee.property?.name === method
  );
}

/**
 * The way a "must not happen" check is made: through `t.checkAbsent`, with a control of this
 * scenario that exists, and a window whose length is a named constant.
 */
const absentRules = {
  "absent-control": {
    create(context: Context) {
      const keys = new Set<string>();
      const controls: { key: string; node: Node }[] = [];
      return {
        CallExpression(node: Node) {
          const isAbsent = isTCall(node, "checkAbsent");
          if (!isCheckCall(node)) {
            return;
          }
          const spec = node.arguments?.[0];
          if (spec?.type !== "ObjectExpression") {
            return;
          }
          const key = stringLiteral(valueOf(spec, "key"));
          if (key !== undefined) {
            keys.add(key);
          }
          if (!isAbsent) {
            return;
          }
          const control = valueOf(spec, "control");
          const controlKey = stringLiteral(control);
          if (controlKey !== undefined) {
            controls.push({ key: controlKey, node: control as Node });
          } else {
            context.report({
              node: spec,
              message:
                "`control` must be the key of a check of this scenario, as a string literal.",
            });
          }
          const window = valueOf(spec, "window");
          if (
            window?.type !== "ObjectExpression" ||
            stringLiteral(valueOf(window, "reason")) === undefined
          ) {
            context.report({
              node: spec,
              message:
                "`window` must be { ms, reason }: how long to watch, and why that long (a string literal).",
            });
          }
        },
        "Program:exit"() {
          for (const control of controls) {
            if (!keys.has(control.key)) {
              context.report({
                node: control.node,
                message: `The control "${control.key}" is not a check of this file. Add the positive check that shows the observation works.`,
              });
            }
          }
        },
      };
    },
  },
};

/** Waits are named: a duration is a constant with a meaning, not a number in a call. */
const durationRules = {
  "named-duration": {
    create(context: Context) {
      const flag = (node: Node | undefined): void => {
        if (node?.type === "Literal" && typeof node.value === "number") {
          context.report({
            node,
            message:
              "Name this duration as a constant (what it is waiting for, and where the number comes from).",
          });
        }
      };
      return {
        CallExpression(node: Node) {
          const method =
            node.callee?.type === "MemberExpression" ? node.callee.property?.name : undefined;
          if (method === "pause") {
            flag(node.arguments?.[0]);
          } else if (method === "waitUntil" || method === "waitFor") {
            flag(node.arguments?.[1]);
          }
        },
        Property(node: Node) {
          if (!node.computed && (node.key?.name === "ms" || node.key?.name === "timeoutMs")) {
            flag(asNode(node.value));
          }
        },
      };
    },
  },

  /** An error that is swallowed turns a failed scenario into a passing one. */
  "no-try-catch": {
    create(context: Context) {
      return {
        TryStatement(node: Node) {
          context.report({
            node,
            message:
              "Do not catch errors in a scenario: a throw is an abort, not something to continue from.",
          });
        },
      };
    },
  },
};

const rules = {
  ...absentRules,
  ...durationRules,
  /** The scenario file's name is its id; the id is an item of the plan. */
  "scenario-id": {
    create(context: Context) {
      return {
        CallExpression(node: Node) {
          const definition = scenarioDefinition(node);
          if (definition === undefined) {
            return;
          }
          const idProperty = propertyNamed(definition, "id");
          const id = stringLiteral(asNode(idProperty?.value));
          if (id === undefined) {
            context.report({ node, message: "The scenario `id` must be a string literal." });
            return;
          }
          const file = basename(context.filename);
          const stem = id.toLowerCase();
          if (
            file !== `${stem}.scenario.ts` &&
            !(file.startsWith(`${stem}-`) && file.endsWith(".scenario.ts"))
          ) {
            context.report({
              node: idProperty as Node,
              message: `The file of scenario ${id} must be named ${stem}.scenario.ts (or ${stem}-<slug>.scenario.ts), not ${file}.`,
            });
          }
          const plan = planOf(context);
          if (plan !== null && !plan.has(id)) {
            context.report({
              node: idProperty as Node,
              message: `${id} is not a plan item in TESTING.md (### ${id}: ...). Add it to the plan or fix the id.`,
            });
          }
        },
      };
    },
  },

  /** A skipped scenario says why: the reason is what the owner reads in the report. */
  "skip-reason": {
    create(context: Context) {
      return {
        CallExpression(node: Node) {
          const definition = scenarioDefinition(node);
          const skip = definition === undefined ? undefined : propertyNamed(definition, "skip");
          if (skip === undefined) {
            return;
          }
          const reason = stringLiteral(asNode(skip.value));
          if (reason === undefined || reason.trim() === "") {
            context.report({
              node: skip,
              message:
                "`skip` must be a non-empty string literal that says what the owner has to decide (and why the scenario expects the behavior it does).",
            });
          }
        },
      };
    },
  },

  /** A scenario file default-exports exactly the result of scenario()/proxyScenario(). */
  "scenario-export": {
    create(context: Context) {
      let found = false;
      return {
        ExportDefaultDeclaration(node: Node) {
          found =
            node.declaration?.type === "CallExpression" &&
            scenarioDefinition(node.declaration) !== undefined;
          if (!found) {
            context.report({
              node,
              message:
                "Export the scenario as `export default scenario({ ... })` (or proxyScenario).",
            });
            found = true;
          }
        },
        "Program:exit"(node: Node) {
          if (isScenarioFile(context) && !found) {
            context.report({
              node,
              message: "A *.scenario.ts file must `export default scenario({ ... })`.",
            });
          }
        },
      };
    },
  },

  /** Waits are named by what they wait for; there is no fixed sleep. */
  "no-sleep": {
    create(context: Context) {
      return {
        ImportSpecifier(node: Node) {
          if (node.imported?.name === "sleep") {
            context.report({
              node,
              message:
                "Do not import `sleep`: wait with env.act / env.settle / env.waitUntil, or t.pause(ms, reason) for game time.",
            });
          }
        },
        CallExpression(node: Node) {
          const name = node.callee?.name;
          if (name === "sleep" || name === "setTimeout") {
            context.report({
              node,
              message: `Do not call ${name}: wait with env.act / env.settle / env.waitUntil, or t.pause(ms, reason) for game time.`,
            });
          }
        },
      };
    },
  },

  /** A harness call that returns a promise must be awaited, or the check runs out of order. */
  "await-harness": {
    create(context: Context) {
      return {
        "ExpressionStatement > CallExpression"(node: Node) {
          const method =
            node.callee?.type === "MemberExpression" ? node.callee.property?.name : undefined;
          const harnessCall =
            method !== undefined &&
            (HARNESS_ASYNC.has(method) ||
              (HARNESS_ASYNC_ON_ENV_OR_BOT.has(method) && isEnvOrBot(node.callee?.object)));
          if (method !== undefined && harnessCall) {
            context.report({ node, message: `\`${method}\` returns a promise: \`await\` it.` });
          }
        },
      };
    },
  },

  /** The shape of t.check calls: literal kebab-case key and title, named expectations, valid covers. */
  "check-shape": {
    create(context: Context) {
      const keys = new Set<string>();
      return {
        CallExpression(node: Node) {
          if (
            !isTCall(node, "check") &&
            !isTCall(node, "unverified") &&
            !isTCall(node, "checkAbsent")
          ) {
            return;
          }
          const spec = node.arguments?.[0];
          if (spec?.type !== "ObjectExpression") {
            context.report({
              node,
              message:
                "Pass the check as an object literal: t.check({ key, title, observed, expect }).",
            });
            return;
          }
          const key = stringLiteral(valueOf(spec, "key"));
          if (key === undefined || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key)) {
            context.report({
              node: spec,
              message: "`key` must be a lower-case kebab-case string literal.",
            });
          } else if (/^[a-z]{2,}-\d+/.test(key)) {
            context.report({
              node: spec,
              message: `\`key\` must not repeat the scenario id (${key}); the id is added for you.`,
            });
          } else if (keys.has(key)) {
            context.report({ node: spec, message: `The key "${key}" is used twice in this file.` });
          } else {
            keys.add(key);
          }
          if (stringLiteral(valueOf(spec, "title")) === undefined) {
            context.report({
              node: spec,
              message: "`title` must be a string literal: say what a player observes.",
            });
          }
          if (isTCall(node, "check")) {
            const expectValue = valueOf(spec, "expect");
            if (
              expectValue?.type !== "ObjectExpression" ||
              (expectValue.properties ?? []).length === 0
            ) {
              context.report({
                node: spec,
                message:
                  '`expect` must be an object literal of named expectations: { "what a pass shows": condition }.',
              });
            } else if (
              (expectValue.properties ?? []).some((p: Node) => p.type !== "Property" || p.computed)
            ) {
              context.report({
                node: expectValue,
                message: "Name every expectation with a literal key.",
              });
            }
            const observed = valueOf(spec, "observed");
            if (observed?.type !== "ObjectExpression") {
              context.report({
                node: spec,
                message: "`observed` must be an object literal of what was observed.",
              });
            }
          }
          const covers = valueOf(spec, "covers");
          const plan = planOf(context);
          if (plan !== null && covers?.type === "ArrayExpression") {
            for (const element of covers.elements ?? []) {
              const id = stringLiteral(element);
              if (id !== undefined && !plan.has(id)) {
                context.report({ node: element, message: `${id} is not an item of TESTING.md.` });
              }
            }
          }
        },
      };
    },
  },

  /** The implicit server-errors check exists; scenarios do not scan the log themselves. */
  "no-manual-error-scan": {
    create(context: Context) {
      return {
        CallExpression(node: Node) {
          if (node.callee?.type === "MemberExpression" && node.callee.property?.name === "errors") {
            context.report({
              node,
              message:
                "Every scenario already checks the server log for errors; declare expected ones with `expectedErrors: [{ pattern, because }]`.",
            });
          }
        },
        Identifier(node: Node) {
          if (node.name === "KNOWN_SERVER_NOISE") {
            context.report({ node, message: "The error check skips known noise already." });
          }
        },
      };
    },
  },

  /** Evidence is rendered from `observed`; do not stringify it by hand. */
  "no-json-evidence": {
    create(context: Context) {
      return {
        "CallExpression[callee.object.name='JSON'][callee.property.name='stringify']"(node: Node) {
          context.report({
            node,
            message: "Put the values in `observed`; the evidence is rendered for you.",
          });
        },
      };
    },
  },
};

export default { meta: { name: "paper-e2e" }, rules };
