import { spawn as nodeSpawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { RunMetrics } from "./internalApi.js";

export type SpawnFn = typeof nodeSpawn;

export interface RunClaudeInput {
  /** 지시문. 이미지와 함께 stdin 으로 간다 — argv 에 싣지 않는다(길이 제한·ps 노출을 피한다). */
  prompt: string;
  /** 내려받은 이미지 파일. claude 에게 파일 경로를 주지 않고 내용(base64)을 stdin 으로 넘긴다. */
  imagePaths: string[];
  mcpConfigPath: string;
  /** 빈 작업 디렉터리. claude 는 파일을 읽는 도구가 없으므로 여기서 읽을 것도 없다. */
  cwd: string;
  timeoutMs: number;
  maxTurns: number;
}

/** claude 를 실제로 띄운 실행에는 항상 metrics 가 붙는다 — 적어도 걸린 시간은 안다(AI-AC-21). */
export type RunClaudeResult =
  | { ok: true; summary: string; metrics?: RunMetrics }
  | { ok: false; error: string; metrics?: RunMetrics };

export interface RunClaudeDeps {
  spawn?: SpawnFn;
  env?: Record<string, string | undefined>;
  bin?: string;
  readFile?: (path: string) => Promise<Buffer>;
  /** 걸린 시간을 재는 시계(ms). 테스트가 갈아 끼운다. */
  now?: () => number;
}

const STDERR_TAIL = 500;

/**
 * claude 프로세스에 넘기는 환경 — PATH, HOME 과 인증 하나뿐이다. 워커 시크릿(AI_WORKER_SECRET)과 Kafka·S3 설정은
 * 넘기지 않는다: claude 는 프롬프트 인젝션에 노출되는 프로세스라 가진 것이 적어야 한다. 구독 토큰이 있으면 그것을 쓰고,
 * API 키는 토큰이 없을 때만 쓴다.
 */
export function buildClaudeEnv(source: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of ["PATH", "HOME"]) {
    const value = source[name];
    if (value) env[name] = value;
  }
  if (source.CLAUDE_CODE_OAUTH_TOKEN) {
    env.CLAUDE_CODE_OAUTH_TOKEN = source.CLAUDE_CODE_OAUTH_TOKEN;
  } else if (source.ANTHROPIC_API_KEY) {
    env.ANTHROPIC_API_KEY = source.ANTHROPIC_API_KEY;
  }
  return env;
}

const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

function mediaTypeOf(path: string): string {
  return MEDIA_TYPES[extname(path).toLowerCase()] ?? "image/png";
}

/**
 * claude 에게 줄 사용자 메시지(stream-json 한 줄). 이미지는 base64 블록으로, 지시문은 마지막 텍스트 블록으로 담는다.
 * 이렇게 하면 claude 에게 `Read` 를 줄 이유가 없다 — 파일을 읽는 도구가 하나라도 있으면 프롬프트 인젝션이
 * /proc/self/environ 으로 OAuth 토큰과 워커 설정을 읽어 낼 수 있다(리뷰 I2).
 */
async function buildUserMessage(input: RunClaudeInput, readFile: (path: string) => Promise<Buffer>): Promise<string> {
  const images = await Promise.all(
    input.imagePaths.map(async (path) => ({
      type: "image",
      source: { type: "base64", media_type: mediaTypeOf(path), data: (await readFile(path)).toString("base64") },
    })),
  );
  return JSON.stringify({
    type: "user",
    message: { role: "user", content: [...images, { type: "text", text: input.prompt }] },
  });
}

/**
 * `claude -p` 를 헤드리스 stream-json 으로 돌린다. 허용 도구는 MCP 서버 woobeee 하나뿐이다(AI-AC-17) —
 * 파일·셸 도구는 없다. 시간이 넘으면 프로세스를 죽이고 {@code timeout} 으로 실패를 알린다(AI-AC-16).
 */
export async function runClaude(input: RunClaudeInput, deps: RunClaudeDeps = {}): Promise<RunClaudeResult> {
  const spawn = deps.spawn ?? nodeSpawn;

  let message: string;
  try {
    message = await buildUserMessage(input, deps.readFile ?? ((path) => readFile(path)));
  } catch (error) {
    return { ok: false, error: `could not read an image: ${error instanceof Error ? error.message : String(error)}` };
  }

  const args = [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--mcp-config", input.mcpConfigPath,
    // 이 설정 파일의 MCP 서버만 쓴다 — 작업 환경에 다른 MCP 설정이 있어도 도구가 늘지 않는다.
    "--strict-mcp-config",
    "--allowedTools", "mcp__woobeee",
    "--max-turns", String(input.maxTurns),
  ];

  const now = deps.now ?? Date.now;
  const startedAt = now();

  return new Promise<RunClaudeResult>((resolve) => {
    let settled = false;
    // 걸린 시간은 워커가 잰 벽시계 시간이다 — claude 가 결과를 못 내고 죽어도(타임아웃) 남는다.
    const settle = (result: RunClaudeResult, usage: RunMetrics = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...result, metrics: { ...usage, durationMs: now() - startedAt } });
    };

    const child = spawn(deps.bin ?? "claude", args, {
      cwd: input.cwd,
      env: buildClaudeEnv(deps.env ?? process.env),
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    // claude 가 일찍 죽으면 stdin 쓰기가 EPIPE 가 된다 — 실패는 close/error 이벤트가 알리므로 여기서는 삼킨다.
    child.stdin?.on("error", () => {});
    child.stdin?.end(`${message}\n`);

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      settle({ ok: false, error: "timeout" });
    }, input.timeoutMs);

    child.on("error", (error: Error) => settle({ ok: false, error: `could not run claude: ${error.message}` }));
    child.on("close", (code: number | null) => {
      const parsed = parseResult(stdout);
      if (parsed?.isError) {
        settle({ ok: false, error: parsed.result || "claude reported an error" }, parsed.usage);
      } else if (code !== 0) {
        settle({ ok: false, error: `exit code ${code}: ${stderr.slice(-STDERR_TAIL)}`.trim() }, parsed?.usage);
      } else if (parsed) {
        settle({ ok: true, summary: parsed.result }, parsed.usage);
      } else {
        settle({ ok: false, error: "unparsable output from claude" });
      }
    });
  });
}

/** stream-json 출력의 마지막 {@code result} 이벤트. 그 줄이 없거나 읽을 수 없으면 null. */
function parseResult(stdout: string): { isError: boolean; result: string; usage: RunMetrics } | null {
  let found: { isError: boolean; result: string; usage: RunMetrics } | null = null;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const event = JSON.parse(trimmed) as ResultEvent;
      if (event.type === "result") {
        found = {
          isError: event.is_error === true,
          result: typeof event.result === "string" ? event.result : "",
          usage: usageOf(event),
        };
      }
    } catch {
      // stream-json 이 아닌 줄(경고 등)은 건너뛴다
    }
  }
  return found;
}

interface ResultEvent {
  type?: string;
  is_error?: boolean;
  result?: unknown;
  num_turns?: unknown;
  total_cost_usd?: unknown;
  usage?: Record<string, unknown> | null;
}

/** 0 이상의 유한한 수만 받는다. 없거나 이상한 값은 "모름" 으로 둔다 — 지표 때문에 보고가 거절되면 안 된다. */
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * {@code result} 이벤트에서 토큰·비용·턴 수를 뽑는다(AI-AC-21). 필드가 빠진 것은 결과에서도 뺀다.
 * 구독 로그인으로 돌 때도 {@code total_cost_usd} 는 API 요금 기준 환산값으로 나온다 — 실제 청구액이 아니다.
 */
function usageOf(event: ResultEvent): RunMetrics {
  const usage = event.usage ?? {};
  const all: RunMetrics = {
    numTurns: count(event.num_turns),
    inputTokens: count(usage.input_tokens),
    outputTokens: count(usage.output_tokens),
    cacheReadTokens: count(usage.cache_read_input_tokens),
    cacheCreationTokens: count(usage.cache_creation_input_tokens),
    costUsd: count(event.total_cost_usd),
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined)) as RunMetrics;
}
