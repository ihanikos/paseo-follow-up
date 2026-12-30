// --only rtl-text (invariant a-paragraph-reads-by-its-letters): Hebrew mixed with English on a question: its words, the
// text to send, the options and the note. Home's pane at a computer's width and a phone's. All data fictional.
import { openHomeRow } from "../ui-home.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const TITLE = "Garden page";
const ASK = "Submit של הטופס מוכן, אפשר לעשות merge?";
const TEXT = ["Review של העציצים מוכן, ואפשר לשלוח אותו היום.", "", "מה השתנה:", "", "1. הכפתור ננעל עד שה-comment נשמר.", "2. Tests: הוספתי בדיקה אחת ב-`src/fern-list.ts`.", "", "- שרך", "- Moss עם **אזוב**", "", "This paragraph is in English, and it stays on the left."].join("\n");

export default {
  names: ["rtl-text"],
  review: true,
  init: k => { kit = k; },
  states: () => [{ key: "rtl-text", title: TITLE, minute: 204, prompt: "Finish the garden page.", steps: [rpc("follow.enroll", { goal: TITLE }), msg("The page is ready."),
    rpc("follow.needs-you", { kind: "decision", ask: ASK, text: TEXT, context: "Pop-up נסגר עכשיו אחרי לחיצה אחת, ובדקתי ב-`~/garden/fern-list.ts` עם `--all` פעמיים.\n\n- Tests: עברו\n- אזוב: מחכה ל-review\n\n> Review אחד נשאר פתוח.\n\n| עציץ | מצב |\n| --- | --- |\n| שרך | ירוק |\n| Moss | יבש |", decisions: [{ question: ASK, options: [{ label: "Merge עכשיו", consequence: "ה-review עבר, ואין שאלות פתוחות." }, { label: "לחכות למחר", consequence: "נשארה בדיקה אחת בטלפון." }, { label: "למחוק", consequence: "Removes the page and its pictures. This can't be undone." }, { label: "Split", consequence: "העמוד נכנס היום, והתמונות בנפרד." }, { label: "Close it", consequence: "Nothing changes on the site." }], recommend: 0 }] })] }],
  run: async ({ shoot }) => {
    const { PHONE, openHome } = kit;
    for (const [size, view] of [["phone", { ...PHONE, height: 1600 }], ["desktop", { width: 1440, height: 1700 }]]) await shoot(`rtl-text-${size}-light`, view, "light", async page => {
      await openHome(page); await page.setViewportSize(view); await openHomeRow(page, TITLE);
      await page.getByRole("button", { name: "Copy text" }).filter({ visible: true }).first().waitFor({ timeout: 60_000 }); await page.getByText("More", { exact: true }).filter({ visible: true }).first().click(); await page.waitForTimeout(800);
    });
  },
};
