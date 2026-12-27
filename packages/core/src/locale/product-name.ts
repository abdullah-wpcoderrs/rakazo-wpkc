export const PRODUCT_NAME = "AgentNex";

/** `text` naming this deployment's product wherever it names the upstream one. */
export function withProductName(text: string): string {
  return text.replaceAll("Rakazo", PRODUCT_NAME);
}
