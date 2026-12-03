package handler

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMatasSentences(t *testing.T) {
	got := matasSentences("Det tager ca. 3 uger. Beta starter 15. oktober i appen. Er det nok? Ja, fx. Ikke mere")
	want := []string{"Det tager ca. 3 uger.", "Beta starter 15. oktober i appen.", "Er det nok?", "Ja, fx. Ikke mere"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("sentences %q", got)
	}
}

func TestMatasDateIn(t *testing.T) {
	for _, c := range []struct{ text, anchor, want string }{
		{"Pilot live 2027-03-01.", "", "2027-03-01"},
		{"Go-live 1.3.2027", "", "2027-03-01"},
		{"Intern beta 15. oktober 2026", "", "2026-10-15"},
		{"Launch on March 15, 2027", "", "2027-03-15"},
		{"Intern beta 15. oktober", "2026-07-14", "2026-10-15"},
		{"Udrulning 10. januar", "2026-11-20T10:00:00Z", "2027-01-10"}, // after the date was said: next year
		{"Intern beta 15. oktober", "", ""},                            // no year and nothing to take it from
		{"Beslutning inden august", "2026-07-14", ""},                  // a month is not a date
		{"Den 31. februar 2027", "", ""},
	} {
		if got, _ := matasDateIn(c.text, c.anchor); got != c.want {
			t.Errorf("%q from %q: %q, want %q", c.text, c.anchor, got, c.want)
		}
	}
}

func TestMatasSuggest(t *testing.T) {
	now := time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)
	field := func(sug []matasSuggestion, f string) []matasSuggestion {
		out := []matasSuggestion{}
		for _, x := range sug {
			if x.Field == f {
				out = append(out, x)
			}
		}
		return out
	}

	// A ClickUp description arrives on one line, its headings inline.
	clickup := "# Product concept An AI chat assistant embedded in Microsoft Teams. # Business problem Today, access to sales data is slow. " +
		"# Goal Make sales insights accessible to everyone through a conversational interface."
	sug := matasSuggest("", clickup, nil, nil, now)
	if g := field(sug, "goals"); len(g) != 1 || g[0].Value != "Make sales insights accessible to everyone through a conversational interface." ||
		g[0].Source != "ClickUp: opgavens beskrivelse, afsnittet «Goal»" || len(sug) != 1 {
		t.Fatalf("clickup %+v", sug)
	}

	// Sections, a cue, a dated sentence; a question is never a suggestion, a past date no milestone.
	desc := "Personlig rådgivning i Matas-appen.\n\n## Mål\n- Større kurv i hudpleje\n- Færre returneringer af forkerte produkter\n\n" +
		"Prioriteter:\n1. Hudpleje før makeup\n\nFokus er på app-brugere i første omgang. Hvad med web?\nIntern beta 15. oktober 2027. Kick-off var 1. maj 2026."
	sug = matasSuggest(desc, "", nil, map[string]bool{}, now)
	goals, prios, miles := field(sug, "goals"), field(sug, "priorities"), field(sug, "milestones")
	if len(goals) != 2 || goals[0].Value != "Større kurv i hudpleje" || goals[0].Source != "Multica: projektbeskrivelsen, afsnittet «Mål»" {
		t.Fatalf("goals %+v", goals)
	}
	if len(prios) != 2 || prios[0].Value != "Hudpleje før makeup" || prios[1].Value != "Fokus er på app-brugere i første omgang." {
		t.Fatalf("priorities %+v", prios)
	}
	if len(miles) != 1 || miles[0].Date != "2027-10-15" || miles[0].Value != "Intern beta 15. oktober 2027." {
		t.Fatalf("milestones %+v", miles)
	}
	// The draft's end date is not suggested again.
	if m := field(matasSuggest(desc, "", nil, map[string]bool{"2027-10-15": true}, now), "milestones"); len(m) != 0 {
		t.Fatalf("end date suggested again %+v", m)
	}

	// Nothing about goals: the first sentence, marked as such. The same text from ClickUp is read once.
	plain := "Automation that can take content from emails and put into Excel spreadsheet. The PoC runs on a local computer."
	sug = matasSuggest(plain, plain, nil, nil, now)
	if len(sug) != 1 || sug[0].Value != "Automation that can take content from emails and put into Excel spreadsheet." ||
		!strings.Contains(sug[0].Source, "første sætning") || strings.Contains(sug[0].Source, "ClickUp") {
		t.Fatalf("first sentence %+v", sug)
	}

	// Memory: decided and recorded posts only, a day without a year takes the year it was said in.
	posts := []matasMemoryPost{
		{ID: "9-1/F-001", Type: "fact", Text: "Den interne beta starter 15. oktober.", SaidAt: "2026-07-14", Source: "MATA-50", Status: "recorded"},
		{ID: "9-1/B-001", Type: "decision", Text: "Målet er en fem procent større kurv.", SaidAt: "2026-07-01", Source: "MATA-51", Status: "confirmed"},
		{ID: "9-1/B-002", Type: "decision", Text: "Målet er at erstatte hele kundeservice.", SaidAt: "2026-07-02", Source: "MATA-52", Status: "proposal"},
		{ID: "9-1/R-001", Type: "risk", Text: "Fokus på hudpleje kan skubbe makeup til 1. marts 2027.", SaidAt: "2026-07-03", Source: "MATA-53", Status: "recorded"},
		{ID: "9-1/F-002", Type: "fact", Text: "Målet er en fem procent større kurv.", SaidAt: "2026-07-01", Source: "MATA-54", Status: "superseded"},
	}
	sug = matasSuggest("", "", posts, nil, time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC))
	if len(sug) != 2 || sug[0].Field != "goals" || sug[0].Source != "9-1/B-001 (MATA-51)" ||
		sug[1].Field != "milestones" || sug[1].Date != "2026-10-15" || sug[1].Source != "9-1/F-001 (MATA-50)" {
		t.Fatalf("memory %+v", sug)
	}
	// The same goal in the description and the memory is one suggestion with both sources.
	sug = matasSuggest("Målet er en fem procent større kurv.", "", posts[1:2], nil, now)
	if len(sug) != 1 || sug[0].Source != "Multica: projektbeskrivelsen; 9-1/B-001 (MATA-51)" {
		t.Fatalf("merged %+v", sug)
	}

	// No description, no ClickUp text, no memory: nothing is guessed.
	if sug := matasSuggest("", "", nil, nil, now); sug == nil || len(sug) != 0 {
		t.Fatalf("empty %+v", sug)
	}
	if sug := matasSuggest("  \n ", "", []matasMemoryPost{{ID: "9-1/B-003", Type: "decision", Text: "Multica flytter til VibeHub.", SaidAt: "2026-07-02", Status: "confirmed"}}, nil, now); len(sug) != 0 {
		t.Fatalf("nothing to suggest %+v", sug)
	}
}

func TestMatasClickUpDescription(t *testing.T) {
	path := filepath.Join(t.TempDir(), "portfolio.json")
	if err := os.WriteFile(path, []byte(`{"rows":[{"source":"hub","id":"abc","description":"Hub"},{"source":"clickup","id":"abc","url":"https://app.clickup.com/t/abc","description":" ClickUp-tekst "}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv(matasPortfolioViewEnv, path)
	meta := func(k, v string) map[string]json.RawMessage {
		return map[string]json.RawMessage{k: json.RawMessage(`"` + v + `"`)}
	}
	if got := matasClickUpDescription(meta("pf_clickup_id", "abc")); got != "ClickUp-tekst" {
		t.Fatalf("by id %q", got)
	}
	if got := matasClickUpDescription(meta("pf_clickup_url", "https://app.clickup.com/t/abc/")); got != "ClickUp-tekst" {
		t.Fatalf("by link %q", got)
	}
	if got := matasClickUpDescription(meta("pf_clickup_id", "zzz")); got != "" {
		t.Fatalf("unknown task %q", got)
	}
	t.Setenv(matasPortfolioViewEnv, filepath.Join(t.TempDir(), "missing.json"))
	if got := matasClickUpDescription(meta("pf_clickup_id", "abc")); got != "" {
		t.Fatalf("missing file %q", got)
	}
}
