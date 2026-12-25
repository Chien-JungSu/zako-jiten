// 使用順序的備援規則（使用者 2026-12-25 要求：主要模型失敗時要自動改用備援模型重試）。
// - 同一件工作（一段詳細內容、一批歌詞、一科考題、一則回覆…）的每次嘗試共用一個 Route：
//   上一次用的模型失敗、寫到一半中斷、逾時或格式不對時，下一次先用還沒試過的模型。
// - 帳號、連線、伺服器這類「不管問什麼都會失敗」的錯誤，兩分鐘內其他工作也先用別的模型，不必每次都再等它失敗。
//   改了使用順序、key 或模型選擇就重新計算。

export interface ModelId {
  provider: string;
  model: string;
}

const keyOf = (m: ModelId) => `${m.provider}|${m.model}`;

/** 模型出問題後，多久內先用其他模型 */
const COOL_MS = 120_000;
const cooling = new Map<string, number>();

/** 換個問題也一樣會失敗的錯誤（後端 errmsg.rs 的說明）；內容太長、被安全機制擋下、空白回覆只和那一次有關，不算 */
const MODEL_TROUBLE = /API key|登入|餘額|配額|速率限制|地區|拒絕存取|找不到|無法啟動|執行失敗|執行到一半|沒有輸出|逾時|無法連上|安全連線|連線就中斷|忙不過來|伺服器暫時/;

export function coolDown(m: ModelId, e: unknown, now = Date.now()) {
  if (MODEL_TROUBLE.test(String((e as any)?.message ?? e))) cooling.set(keyOf(m), now + COOL_MS);
}
/** 這個模型剛剛成功（傳模型），或設定改了（不傳，全部重新計算） */
export function clearCooling(m?: ModelId) {
  if (m) cooling.delete(keyOf(m));
  else cooling.clear();
}

export class Route {
  private tried: Set<string>;
  private last: string | null = null;
  private chain: string[] = [];

  /** tried：一開始就排到後面的模型（例如上一輪漏翻的那個） */
  constructor(tried: Iterable<string> = []) {
    this.tried = new Set(tried);
  }

  /**
   * 開始一次嘗試，回傳這次的模型順序：沒試過的在前、最近出問題的其次、這件工作已經試過的最後，同類照使用順序。
   * 同一個 Route 再次開始，就表示上一次的結果不能用；全部都試過時從頭輪起。
   */
  start<T extends ModelId>(chain: T[], now = Date.now()): T[] {
    if (this.last) this.tried.add(this.last);
    this.last = null;
    this.chain = chain.map(keyOf);
    if (this.chain.every((k) => this.tried.has(k))) this.tried.clear();
    const rank = (m: T) => (this.tried.has(keyOf(m)) ? 2 : (cooling.get(keyOf(m)) ?? 0) > now ? 1 : 0);
    return [...chain].sort((a, b) => rank(a) - rank(b));
  }

  /** 正要呼叫這個模型 */
  use(m: ModelId) {
    if (this.last) this.tried.add(this.last);
    this.last = keyOf(m);
  }

  /** 最後一次呼叫的模型 */
  get current() {
    return this.last;
  }

  /** 還有沒試過的模型：可以馬上換過去，不必等 */
  hasNext(): boolean {
    return this.chain.some((k) => k !== this.last && !this.tried.has(k));
  }
}

/**
 * 寫到一半才失敗：能不能馬上請下一個模型從中斷處接著寫。
 * 使用者取消、達到輸出上限（由使用者按「繼續生成」）時不換。
 */
export const canResume = (e: any, route: Route, signal?: AbortSignal) =>
  !signal?.aborted && e?.name !== "AbortError" && e?.name !== "TruncatedError" && route.hasNext();
