/**
 * What people type as the apostrophe in "don't" on a phone, in an editor or on another keyboard, as the plain one. Only
 * inside a word ("#12's" too): around words the same signs are quotes and stay. Every rule that reads the developer's words
 * for a yes or a no takes them through this first, so none has to know the signs (any-agent-starts-a-workspace,
 * the-assistant-acts-on-their-word).
 */
export const plainApostrophes = (text: string): string => text.replace(/(?<=[\p{L}\p{N}])[\u2018\u2019\u02bc\u00b4`](?=\p{L})/gu, "'");
