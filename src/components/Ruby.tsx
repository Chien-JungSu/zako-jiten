import { Fragment, useSyncExternalStore } from "react";
import { parseRubyMarkup, RubyPart } from "../lib/kana";
import { readingsVersion, subscribeReadings } from "../lib/furigana";

/** 辭典讀音（備援）非同步查到後重繪。 */
export function useReadingsVersion() {
  return useSyncExternalStore(subscribeReadings, readingsVersion);
}

/** 振假名放在漢字正上方，大小約主字 44%（CSS 控制，最小 8px）。 */
export function Ruby({ parts }: { parts: RubyPart[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.r && p.r !== p.t ? (
          <ruby key={i}>
            {p.t}
            <rt>{p.r}</rt>
          </ruby>
        ) : (
          <Fragment key={i}>{p.t}</Fragment>
        ),
      )}
    </>
  );
}

/** 解析 ｛漢字｜かな｝ 記法並顯示振假名。 */
export function RubyText({ text }: { text: string }) {
  return <Ruby parts={parseRubyMarkup(text)} />;
}
