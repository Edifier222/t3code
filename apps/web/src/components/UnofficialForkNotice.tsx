import { T } from "gt-react";

/** Required by TRADEMARK.md: a fork must say it is unofficial wherever it names itself. */
export function UnofficialForkNotice(props: { readonly className?: string }) {
  return (
    <span className={props.className}>
      <T>An unofficial fork based on the T3 Code source code. Not affiliated with T3 Tools, Inc.</T>
    </span>
  );
}
