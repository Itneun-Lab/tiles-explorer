// AI CLI 설치 여부 캐시 — cmd-lib 의 check_cli_installed(탭 시작과 같은 PATH 조회)를
// 5분 캐시로 감싼다(ai-explorer toolAvailability 이식). 드롭다운을 열 때마다 PATH 를
// 다시 훑지 않기 위한 것. 설치 안내 모달의 [설치 확인]은 refresh=true 로 강제 재조회한다.
// 백엔드가 null(알 수 없음 — PATH 의 응답 없는 경로 등으로 시간 안에 판단 못 함)로 답한
// 이름은 "없음"으로 막지 않고(키를 비워 둔다) 오래 캐시하지도 않는다.
import { invoke } from "@tauri-apps/api/core";
import { CLI_KINDS, CLI_META, type CliKind } from "cmd-lib/cli";

export type CliAvailability = Partial<Record<CliKind, boolean>>;

const TTL_MS = 5 * 60 * 1000;
/** 알 수 없는 이름이 하나라도 있는 결과는 짧게만 둔다(드롭다운을 열 때마다 3초 조회를 되풀이하지 않을 정도로). */
const UNKNOWN_TTL_MS = 30 * 1000;
let cache: { at: number; ttl: number; value: CliAvailability } | null = null;
let inflight: Promise<CliAvailability> | null = null;

/** npm(Node.js)이 있는지 — npm 으로 설치하는 CLI 의 안내에서 Node.js 단계를 보일지 정한다.
 *  확인할 수 없으면 null(안내는 예전처럼 CLI 설치 명령만). 캐시하지 않는다. */
export async function isNpmInstalled(): Promise<boolean | null> {
  try {
    const res = await invoke<Record<string, boolean | null>>("check_cli_installed", { names: ["npm"] });
    return typeof res.npm === "boolean" ? res.npm : null;
  } catch {
    return null;
  }
}

export async function getCliAvailability(refresh = false): Promise<CliAvailability> {
  if (!refresh && cache && Date.now() - cache.at < cache.ttl) return cache.value;
  if (!refresh && inflight) return inflight;

  const aiKinds = CLI_KINDS.filter((k) => CLI_META[k].ai);
  const run = (async (): Promise<CliAvailability> => {
    try {
      const names = aiKinds.map((k) => CLI_META[k].binary);
      const res = await invoke<Record<string, boolean | null>>("check_cli_installed", { names });
      const value: CliAvailability = {};
      let unknown = false;
      for (const k of aiKinds) {
        const answer = res[CLI_META[k].binary];
        if (answer === null) { unknown = true; continue; }
        value[k] = answer ?? false;
      }
      cache = { at: Date.now(), ttl: unknown ? UNKNOWN_TTL_MS : TTL_MS, value };
      return value;
    } catch {
      // 명령 미등록/실패 — 감지 불가일 뿐이므로 뱃지 없이(빈 맵) 동작.
      return {};
    } finally {
      inflight = null;
    }
  })();
  inflight = run;
  return run;
}
