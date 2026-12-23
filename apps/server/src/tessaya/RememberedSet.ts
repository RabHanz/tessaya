// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";

import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.String)));

/** A set of strings that outlives a restart. An unreadable or unwritable file only costs the memory, never the caller. */
export class RememberedSet extends Set<string> {
  readonly #file: string | undefined;

  constructor(file: string | undefined) {
    super();
    this.#file = file;
    if (file === undefined) return;
    try {
      for (const entry of Option.getOrElse(decode(NodeFS.readFileSync(file, "utf8")), () => [])) {
        super.add(entry);
      }
    } catch {
      // First run, or unreadable: start empty.
    }
  }

  override add(entry: string): this {
    if (this.has(entry)) return this;
    super.add(entry);
    this.#save();
    return this;
  }

  override delete(entry: string): boolean {
    const removed = super.delete(entry);
    if (removed) this.#save();
    return removed;
  }

  #save() {
    if (this.#file === undefined) return;
    try {
      NodeFS.writeFileSync(`${this.#file}.tmp`, JSON.stringify([...this]));
      NodeFS.renameSync(`${this.#file}.tmp`, this.#file);
    } catch {
      // The set still holds for this process.
    }
  }
}
