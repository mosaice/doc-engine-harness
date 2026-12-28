import type { AnnotationTable, DocumentNode } from "../../l0-model/index.ts";
import type { HeaderFooterCatalog } from "../../l8-layout/header-footer.ts";
import {
  type CanonicalDocBundle,
  CodecValidationError,
  type DocumentCodec,
  validateCanonicalBundle,
} from "./types.ts";

export interface CanonicalJsonEnvelope {
  readonly schemaVersion: 1;
  readonly format: "docengine-canonical-json";
  readonly doc: DocumentNode;
  readonly annotations: AnnotationTable;
  readonly subflows?: HeaderFooterCatalog;
}

export const CanonicalJsonCodec: DocumentCodec<string> = {
  formatId: "canonical-json",
  label: "Canonical DocJSON",
  fileExtension: ".docjson",
  mimeType: "application/vnd.docengine+json",

  serialize(bundle: CanonicalDocBundle): string {
    const validated = validateCanonicalBundle(bundle);
    const envelope: CanonicalJsonEnvelope = {
      schemaVersion: 1,
      format: "docengine-canonical-json",
      doc: validated.doc,
      annotations: validated.annotations,
      ...(validated.subflows !== undefined ? { subflows: validated.subflows } : {}),
    };
    return JSON.stringify(envelope, null, 2);
  },

  deserialize(raw: string): CanonicalDocBundle {
    if (typeof raw !== "string") {
      throw new CodecValidationError("INVALID_JSON_INPUT", "Expected JSON string input.");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new CodecValidationError(
        "MALFORMED_JSON",
        `Failed to parse Canonical DocJSON: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new CodecValidationError(
        "INVALID_ENVELOPE",
        "Canonical DocJSON root must be an object.",
      );
    }
    const env = parsed as Record<string, unknown>;
    if (env.schemaVersion !== 1) {
      throw new CodecValidationError(
        "UNSUPPORTED_SCHEMA_VERSION",
        `Unsupported schemaVersion '${String(env.schemaVersion)}'; expected 1.`,
      );
    }
    if (env.format !== "docengine-canonical-json") {
      throw new CodecValidationError(
        "UNSUPPORTED_FORMAT",
        `Unsupported format '${String(env.format)}'; expected 'docengine-canonical-json'.`,
      );
    }
    return validateCanonicalBundle({
      doc: env.doc,
      annotations: env.annotations,
      ...(env.subflows !== undefined ? { subflows: env.subflows } : {}),
    });
  },
};
