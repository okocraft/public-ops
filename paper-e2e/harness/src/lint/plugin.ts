// The paper-e2e lint plugin: rules for scenario files, run by oxlint (`paper-e2e check`). It has no
// runtime dependencies and reads the plan (TESTING.md) the CLI names in the settings.
import { basename } from "node:path";
import { loadPlan, type Plan } from "../plan.ts";

interface Node {
  type: string;
  [key: string]: any;
}
interface Context {
  filename: string;
  settings: { paperE2e?: { plan?: string | null } };
  report(report: { node: Node; message: string }): void;
}

const HARNESS_ASYNC = new Set([
  "step",
  "pause",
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
  "fill",
  "inWorld",
  "serverOf",
  "waitForCommand",
  "dig",
  "position",
  "players",
]);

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

function isTCall(node: Node, method: string): boolean {
  return (
    node.callee?.type === "MemberExpression" &&
    node.callee.object?.name === "t" &&
    node.callee.property?.name === method
  );
}

const rules = {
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
          const id = stringLiteral(idProperty?.value);
          if (id === undefined) {
            context.report({ node, message: "The scenario `id` must be a string literal." });
            return;
          }
          const file = basename(context.filename);
          const stem = id.toLowerCase();
          if (file !== `${stem}.scenario.ts` && !file.startsWith(`${stem}-`)) {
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
          if (method !== undefined && HARNESS_ASYNC.has(method)) {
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
          if (!isTCall(node, "check") && !isTCall(node, "unverified")) {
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
          const key = stringLiteral(propertyNamed(spec, "key")?.value);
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
          if (stringLiteral(propertyNamed(spec, "title")?.value) === undefined) {
            context.report({
              node: spec,
              message: "`title` must be a string literal: say what a player observes.",
            });
          }
          if (isTCall(node, "check")) {
            const expectValue = propertyNamed(spec, "expect")?.value;
            if (expectValue?.type !== "ObjectExpression" || expectValue.properties.length === 0) {
              context.report({
                node: spec,
                message:
                  '`expect` must be an object literal of named expectations: { "what a pass shows": condition }.',
              });
            } else if (
              expectValue.properties.some((p: Node) => p.type !== "Property" || p.computed)
            ) {
              context.report({
                node: expectValue,
                message: "Name every expectation with a literal key.",
              });
            }
            const observed = propertyNamed(spec, "observed")?.value;
            if (observed?.type !== "ObjectExpression") {
              context.report({
                node: spec,
                message: "`observed` must be an object literal of what was observed.",
              });
            }
          }
          const covers = propertyNamed(spec, "covers")?.value;
          const plan = planOf(context);
          if (plan !== null && covers?.type === "ArrayExpression") {
            for (const element of covers.elements) {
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
