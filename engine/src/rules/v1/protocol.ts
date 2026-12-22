import {
  COLORS,
  MAX_LOADOUT_OPS_PER_TIER,
  MAX_PROTOCOL_OPS_PER_TIER,
  PARAM_NAMES,
  type ParamName,
  type PartialUniform,
  type Protocol,
  type Rng,
  type Uniform,
  formatUniform,
  parseUniformLiteral,
} from "./model.js";

export type TierName = "retreat" | "stand_down" | "focus" | "attack";
export const TIER_NAMES: readonly TierName[] = ["retreat", "stand_down", "focus", "attack"];

export interface EvalContext {
  round: number;
  my_soldiers: number;
  my_strength: number;
  my_loss_pct: number;
  uniform: Uniform;
  soldiers: number;
  kills_taken: number;
  params: Record<ParamName, PartialUniform | null>;
  rng: Rng;
}

type TokenType =
  | "IDENT"
  | "PARAM"
  | "STRING"
  | "NUMBER"
  | "LPAREN"
  | "RPAREN"
  | "COMMA"
  | "OP"
  | "EOF";

interface Token {
  type: TokenType;
  value: string;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "LPAREN", value: "(" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "RPAREN", value: ")" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "COMMA", value: "," });
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let str = "";
      while (i < input.length && input[i] !== quote) {
        str += input[i++];
      }
      if (i >= input.length) throw new Error(`Unterminated string literal in expression: ${input}`);
      i++; // consume closing quote
      tokens.push({ type: "STRING", value: str });
      continue;
    }
    // Two-char comparison operators
    const two = input.slice(i, i + 2);
    if (two === ">=" || two === "<=" || two === "!=" || two === "<>") {
      tokens.push({ type: "OP", value: two });
      i += 2;
      continue;
    }
    // Single-char operators
    if ("=<>+-*/".includes(ch)) {
      tokens.push({ type: "OP", value: ch });
      i++;
      continue;
    }
    // Numbers
    if (/[0-9]/.test(ch)) {
      let num = "";
      while (i < input.length && /[0-9.]/.test(input[i]!)) {
        num += input[i++];
      }
      if (Number.isNaN(Number(num))) throw new Error(`Invalid number '${num}'`);
      tokens.push({ type: "NUMBER", value: num });
      continue;
    }
    // Params ($SELF, $ALLY.coat, etc.)
    if (ch === "$") {
      let p = "$";
      i++;
      while (i < input.length && /[A-Za-z0-9_.]/.test(input[i]!)) {
        p += input[i++];
      }
      tokens.push({ type: "PARAM", value: p });
      continue;
    }
    // Identifiers & keywords (uniform.coat, my_soldiers, IS, NOT, IN, AND, OR, chance)
    if (/[A-Za-z_]/.test(ch)) {
      let ident = "";
      while (i < input.length && /[A-Za-z0-9_.]/.test(input[i]!)) {
        ident += input[i++];
      }
      tokens.push({ type: "IDENT", value: ident });
      continue;
    }
    throw new Error(`Unexpected character '${ch}' in protocol expression`);
  }
  tokens.push({ type: "EOF", value: "" });
  return tokens;
}

type AstNode =
  | { kind: "bool_lit"; value: boolean }
  | { kind: "num_lit"; value: number }
  | { kind: "str_lit"; value: string }
  | { kind: "var"; name: string }
  | { kind: "param"; name: ParamName; field?: "coat" | "trim" }
  | { kind: "chance"; pct: number }
  | { kind: "not"; operand: AstNode }
  | { kind: "logical"; op: "AND" | "OR"; left: AstNode; right: AstNode }
  | { kind: "arith"; op: "+" | "-" | "*" | "/"; left: AstNode; right: AstNode }
  | { kind: "compare"; op: "IS" | "IS NOT" | ">" | ">=" | "<" | "<="; left: AstNode; right: AstNode }
  | { kind: "in"; negated: boolean; left: AstNode; list: AstNode[] };

const ALLOWED_VARS = new Set([
  "round",
  "my_soldiers",
  "my_strength",
  "my_loss_pct",
  "uniform",
  "uniform.coat",
  "uniform.trim",
  "soldiers",
  "kills_taken",
]);

class Parser {
  private pos = 0;
  public logicalOpCount = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos]!;
  }

  private consume(): Token {
    return this.tokens[this.pos++]!;
  }

  private matchKeyword(kw: string): boolean {
    const t = this.peek();
    if (t.type === "IDENT" && t.value.toUpperCase() === kw) {
      this.consume();
      return true;
    }
    return false;
  }

  parse(): AstNode {
    const node = this.parseOr();
    if (this.peek().type !== "EOF") {
      throw new Error(`Unexpected token '${this.peek().value}' in protocol expression`);
    }
    return node;
  }

  private parseOr(): AstNode {
    let left = this.parseAnd();
    while (this.matchKeyword("OR")) {
      this.logicalOpCount++;
      const right = this.parseAnd();
      left = { kind: "logical", op: "OR", left, right };
    }
    return left;
  }

  private parseAnd(): AstNode {
    let left = this.parseNot();
    while (this.matchKeyword("AND")) {
      this.logicalOpCount++;
      const right = this.parseNot();
      left = { kind: "logical", op: "AND", left, right };
    }
    return left;
  }

  private parseNot(): AstNode {
    if (this.matchKeyword("NOT")) {
      return { kind: "not", operand: this.parseNot() };
    }
    return this.parseComparison();
  }

  private parseComparison(): AstNode {
    const left = this.parseAddSub();
    const t = this.peek();

    // IS / IS NOT
    if (t.type === "IDENT" && t.value.toUpperCase() === "IS") {
      this.consume();
      if (this.matchKeyword("NOT")) {
        return { kind: "compare", op: "IS NOT", left, right: this.parseAddSub() };
      }
      return { kind: "compare", op: "IS", left, right: this.parseAddSub() };
    }

    // NOT IN (...)
    if (t.type === "IDENT" && t.value.toUpperCase() === "NOT") {
      const next = this.tokens[this.pos + 1];
      if (next && next.type === "IDENT" && next.value.toUpperCase() === "IN") {
        this.consume(); // NOT
        this.consume(); // IN
        return { kind: "in", negated: true, left, list: this.parseValueList() };
      }
    }

    // IN (...)
    if (t.type === "IDENT" && t.value.toUpperCase() === "IN") {
      this.consume();
      return { kind: "in", negated: false, left, list: this.parseValueList() };
    }

    // SQL aliases and numeric comparisons
    if (t.type === "OP") {
      if (t.value === "=") {
        this.consume();
        return { kind: "compare", op: "IS", left, right: this.parseAddSub() };
      }
      if (t.value === "!=" || t.value === "<>") {
        this.consume();
        return { kind: "compare", op: "IS NOT", left, right: this.parseAddSub() };
      }
      if (t.value === ">" || t.value === ">=" || t.value === "<" || t.value === "<=") {
        this.consume();
        return { kind: "compare", op: t.value, left, right: this.parseAddSub() };
      }
    }

    return left;
  }

  private parseValueList(): AstNode[] {
    if (this.peek().type !== "LPAREN") {
      throw new Error("Expected '(' after IN / NOT IN");
    }
    this.consume();
    const list: AstNode[] = [];
    if (this.peek().type !== "RPAREN") {
      list.push(this.parseAddSub());
      while (this.peek().type === "COMMA") {
        this.consume();
        list.push(this.parseAddSub());
      }
    }
    if (this.peek().type !== "RPAREN") {
      throw new Error("Expected ')' to close IN / NOT IN list");
    }
    this.consume();
    return list;
  }

  private parseAddSub(): AstNode {
    let left = this.parseMulDiv();
    while (this.peek().type === "OP" && (this.peek().value === "+" || this.peek().value === "-")) {
      const op = this.consume().value as "+" | "-";
      left = { kind: "arith", op, left, right: this.parseMulDiv() };
    }
    return left;
  }

  private parseMulDiv(): AstNode {
    let left = this.parsePrimary();
    while (this.peek().type === "OP" && (this.peek().value === "*" || this.peek().value === "/")) {
      const op = this.consume().value as "*" | "/";
      left = { kind: "arith", op, left, right: this.parsePrimary() };
    }
    return left;
  }

  private parsePrimary(): AstNode {
    const t = this.peek();

    if (t.type === "LPAREN") {
      this.consume();
      const expr = this.parseOr();
      if (this.peek().type !== "RPAREN") {
        throw new Error("Expected closing ')'");
      }
      this.consume();
      return expr;
    }

    if (t.type === "NUMBER") {
      this.consume();
      return { kind: "num_lit", value: Number(t.value) };
    }

    if (t.type === "STRING") {
      this.consume();
      return { kind: "str_lit", value: t.value };
    }

    if (t.type === "PARAM") {
      this.consume();
      const [base, field, ...rest] = t.value.split(".");
      if (rest.length > 0 || !PARAM_NAMES.includes(base as ParamName)) {
        throw new Error(`Invalid parameter '${t.value}'`);
      }
      if (field !== undefined && field !== "coat" && field !== "trim") {
        throw new Error(`Invalid parameter field '${t.value}'`);
      }
      return field
        ? { kind: "param", name: base as ParamName, field }
        : { kind: "param", name: base as ParamName };
    }

    if (t.type === "IDENT") {
      const upper = t.value.toUpperCase();
      if (upper === "TRUE") {
        this.consume();
        return { kind: "bool_lit", value: true };
      }
      if (upper === "FALSE") {
        this.consume();
        return { kind: "bool_lit", value: false };
      }
      if (t.value.toLowerCase() === "chance") {
        this.consume();
        if (this.peek().type !== "LPAREN") throw new Error("Expected '(' after chance");
        this.consume();
        const numTok = this.consume();
        if (numTok.type !== "NUMBER") throw new Error("chance(pct) requires a numeric percentage");
        if (this.peek().type !== "RPAREN") throw new Error("Expected ')' after chance(pct)");
        this.consume();
        const pct = Number(numTok.value);
        if (pct < 0 || pct > 100) throw new Error("chance(pct) must be between 0 and 100");
        return { kind: "chance", pct };
      }
      const lower = t.value.toLowerCase();
      if (!ALLOWED_VARS.has(lower)) {
        throw new Error(`Unknown identifier '${t.value}' in protocol expression`);
      }
      this.consume();
      return { kind: "var", name: lower };
    }

    throw new Error(`Unexpected token '${t.value || t.type}' in protocol expression`);
  }
}

export interface ParsedExpression {
  ast: AstNode;
  logicalOpCount: number;
}

export function parseProtocolExpression(expr: string): ParsedExpression {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { ast: { kind: "bool_lit", value: false }, logicalOpCount: 0 };
  }
  const tokens = tokenize(trimmed);
  const parser = new Parser(tokens);
  const ast = parser.parse();
  return { ast, logicalOpCount: parser.logicalOpCount };
}

export function validateSingleProtocolTiers(tiers: Record<TierName, string>): void {
  for (const tier of TIER_NAMES) {
    const parsed = parseProtocolExpression(tiers[tier]);
    if (parsed.logicalOpCount > MAX_PROTOCOL_OPS_PER_TIER) {
      throw new Error(
        `Protocol tier '${tier}' has ${parsed.logicalOpCount} AND/OR operators (max ${MAX_PROTOCOL_OPS_PER_TIER})`,
      );
    }
  }
}

export function validateCombinedLoadout(protocols: Protocol[]): void {
  for (const tier of TIER_NAMES) {
    const nonEmpty = protocols.map(p => p[tier].trim()).filter(Boolean);
    if (nonEmpty.length === 0) continue;
    let totalOps = Math.max(0, nonEmpty.length - 1); // OR connectors between protocols
    for (const formula of nonEmpty) {
      totalOps += parseProtocolExpression(formula).logicalOpCount;
    }
    if (totalOps > MAX_LOADOUT_OPS_PER_TIER) {
      throw new Error(
        `Combined loadout tier '${tier}' has ${totalOps} AND/OR operators (max ${MAX_LOADOUT_OPS_PER_TIER})`,
      );
    }
  }
}

type EvalValue = boolean | number | string | null;

function normalizeColorOrUniform(val: string): string {
  const u = parseUniformLiteral(val);
  if (u) return formatUniform(u);
  const color = COLORS.find(c => c.toLowerCase() === val.trim().toLowerCase());
  return color ?? val.trim();
}

function evalNode(node: AstNode, ctx: EvalContext): EvalValue {
  switch (node.kind) {
    case "bool_lit":
      return node.value;
    case "num_lit":
      return node.value;
    case "str_lit":
      return normalizeColorOrUniform(node.value);
    case "chance":
      return ctx.rng.next() * 100 < node.pct;
    case "var":
      switch (node.name) {
        case "round": return ctx.round;
        case "my_soldiers": return ctx.my_soldiers;
        case "my_strength": return ctx.my_strength;
        case "my_loss_pct": return ctx.my_loss_pct;
        case "uniform": return formatUniform(ctx.uniform);
        case "uniform.coat": return ctx.uniform.coat;
        case "uniform.trim": return ctx.uniform.trim;
        case "soldiers": return ctx.soldiers;
        case "kills_taken": return ctx.kills_taken;
        default: return null;
      }
    case "param": {
      const p = ctx.params[node.name];
      if (!p) return null;
      if (node.field === "coat") return p.coat ?? null;
      if (node.field === "trim") return p.trim ?? null;
      if (!p.coat || !p.trim) return null;
      return formatUniform({ coat: p.coat, trim: p.trim });
    }
    case "not":
      return !Boolean(evalNode(node.operand, ctx));
    case "logical":
      if (node.op === "AND") {
        return Boolean(evalNode(node.left, ctx)) && Boolean(evalNode(node.right, ctx));
      }
      return Boolean(evalNode(node.left, ctx)) || Boolean(evalNode(node.right, ctx));
    case "arith": {
      const l = evalNode(node.left, ctx);
      const r = evalNode(node.right, ctx);
      if (typeof l !== "number" || typeof r !== "number") return null;
      switch (node.op) {
        case "+": return l + r;
        case "-": return l - r;
        case "*": return l * r;
        case "/": return r === 0 ? null : l / r;
      }
    }
    case "compare": {
      const l = evalNode(node.left, ctx);
      const r = evalNode(node.right, ctx);
      // Null-safety: any comparison referencing an unbound/null $PARAM evaluates to FALSE
      if (l === null || r === null) return false;
      switch (node.op) {
        case "IS": return l === r;
        case "IS NOT": return l !== r;
        case ">": return typeof l === "number" && typeof r === "number" && l > r;
        case ">=": return typeof l === "number" && typeof r === "number" && l >= r;
        case "<": return typeof l === "number" && typeof r === "number" && l < r;
        case "<=": return typeof l === "number" && typeof r === "number" && l <= r;
      }
    }
    case "in": {
      const l = evalNode(node.left, ctx);
      if (l === null) return false;
      let matched = false;
      for (const item of node.list) {
        const v = evalNode(item, ctx);
        if (v !== null && v === l) {
          matched = true;
          break;
        }
      }
      return node.negated ? !matched : matched;
    }
  }
}

export function evaluateTier(protocols: Protocol[], tier: TierName, ctx: EvalContext): boolean {
  for (const proto of protocols) {
    const formula = proto[tier].trim();
    if (!formula) continue;
    const { ast } = parseProtocolExpression(formula);
    if (Boolean(evalNode(ast, ctx))) return true;
  }
  return false;
}
