package handler

import (
	"encoding/json"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Suggestions for a project's context (MATA-346): goals, priorities and milestones the owners
// have already written somewhere else. The draft reads the project's description in Multica, the
// description of its ClickUp task (when the intake links one) and the released memory. A
// suggestion is never put in the draft itself: it is a question for the owner with where it comes
// from («Er målet …? Kilde: …»), and only what the owner confirms is saved. The reading is plain
// rules, no model: a section headed «Mål» or «Goal», a sentence that says «målet er» or «fokus
// er», a sentence with a date. A text that says nothing of the kind gives no suggestion, and a
// project without a description or memory gets none at all.

const (
	matasPortfolioViewEnv     = "MATAS_PORTFOLIO_VIEW"
	matasPortfolioViewDefault = "/data/diamond-views/portfolio.json"
	matasSuggestMaxRunes      = 200 // what the context accepts per goal, priority or milestone
)

type matasSuggestion struct {
	Field  string `json:"field"` // goals, priorities or milestones
	Value  string `json:"value"`
	Date   string `json:"date,omitempty"` // milestones: YYYY-MM-DD
	Source string `json:"source"`
}

// matasPiece is a sentence or a list item of a free text, with the heading it stands under.
type matasPiece struct{ Heading, Text string }

var (
	matasGoalHeadings = []string{"mål", "målet", "målene", "formål", "formålet", "projektets mål", "effektmål", "forretningsmål",
		"målsætning", "succeskriterier", "goal", "goals", "the goal", "our goal", "business goal", "business goals", "objective",
		"objectives", "purpose", "aim", "success criteria"}
	matasPriorityHeadings = []string{"prioriteter", "prioritet", "prioritering", "prioriteringer", "fokus", "fokusområder",
		"priorities", "priority", "focus"}
	// Phrases that make a sentence outside such a section a candidate.
	matasGoalCues = []string{"målet", "målene", "formålet", "vores mål", "projektets mål", "målsætningen", "the goal", "our goal", "the aim", "the objective", "the purpose"}
	// Not the bare verbs («prioritize actions», «med fokus på»): they say little about the project.
	matasPriorityCues = []string{"prioritet", "prioriteter", "prioriteres", "prioriterer", "prioriteret", "fokus er", "fokus ligger", "vores fokus",
		"først og fremmest", "priority", "our focus", "focus is"}

	matasInlineHeadingRE = regexp.MustCompile(`\s+#{1,6}\s+`)
	matasHeadingRE       = regexp.MustCompile(`^#{1,6}\s*`)
	matasBulletRE        = regexp.MustCompile(`^(?:[-*•–]|\d{1,2}[.)])\s+`)
	matasLabelRE         = regexp.MustCompile(`^\*{0,2}([\p{L} ]{2,30}?)\*{0,2}\s*:\*{0,2}\s*(.*)$`)

	matasMonths = map[string]time.Month{"januar": 1, "january": 1, "jan": 1, "februar": 2, "february": 2, "feb": 2, "marts": 3, "march": 3,
		"mar": 3, "april": 4, "apr": 4, "maj": 5, "may": 5, "juni": 6, "june": 6, "jun": 6, "juli": 7, "july": 7, "jul": 7,
		"august": 8, "aug": 8, "september": 9, "sept": 9, "sep": 9, "oktober": 10, "october": 10, "okt": 10, "oct": 10,
		"november": 11, "nov": 11, "december": 12, "dec": 12}
	matasMonthNames  = `januar|january|februar|february|marts|march|april|maj|may|juni|june|juli|july|august|september|oktober|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|okt|oct|nov|dec`
	matasDateISORE   = regexp.MustCompile(`\b(20\d\d)-(\d\d)-(\d\d)\b`)
	matasDateNumRE   = regexp.MustCompile(`\b(\d{1,2})[./](\d{1,2})[./](20\d\d)\b`)
	matasDateDayRE   = regexp.MustCompile(`(?i)\b(\d{1,2})\.?\s+(` + matasMonthNames + `)\b\.?(?:\s+(20\d\d)\b)?`)
	matasDateMonthRE = regexp.MustCompile(`(?i)\b(` + matasMonthNames + `)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)\b`)
	// Abbreviations a sentence does not end at.
	matasAbbrevs = map[string]bool{"fx": true, "ca": true, "bl": true, "a": true, "mv": true, "osv": true, "dvs": true, "evt": true, "inkl": true,
		"ift": true, "jf": true, "nr": true, "pga": true, "e.g": true, "i.e": true, "etc": true, "vs": true, "approx": true}
)

// matasHeadingKind: goals, priorities, or "" for any other heading.
func matasHeadingKind(heading string) string {
	h := matasNorm(strings.Trim(heading, "*:#. "))
	switch {
	case slices.Contains(matasGoalHeadings, h):
		return "goals"
	case slices.Contains(matasPriorityHeadings, h):
		return "priorities"
	}
	return ""
}

// matasSplitHeading splits "Goal Make sales insights …", a heading run together with its text as
// ClickUp sends it, at a known heading. A short line is a heading on its own.
func matasSplitHeading(line string) (string, string) {
	if len(strings.Fields(line)) <= 5 {
		return line, ""
	}
	lower := strings.ToLower(line)
	best := ""
	for _, h := range append(slices.Clone(matasGoalHeadings), matasPriorityHeadings...) {
		if strings.HasPrefix(lower, h+" ") && len(h) > len(best) {
			best = h
		}
	}
	if best == "" {
		return "", line
	}
	return line[:len(best)], strings.TrimSpace(line[len(best):])
}

// matasSentences splits a paragraph at ., ! and ? followed by a capital letter; not after a day
// («15. Oktober») or a common abbreviation («ca. 3 uger»).
func matasSentences(text string) []string {
	out := []string{}
	r := []rune(text)
	start := 0
	for i := 0; i < len(r); i++ {
		if r[i] != '.' && r[i] != '!' && r[i] != '?' {
			continue
		}
		j := i + 1
		for j < len(r) && unicode.IsSpace(r[j]) {
			j++
		}
		if j == i+1 || j >= len(r) || !(unicode.IsUpper(r[j]) || r[j] == '"' || r[j] == '«') {
			continue
		}
		k := i
		for k > start && !unicode.IsSpace(r[k-1]) {
			k--
		}
		word := strings.ToLower(strings.Trim(string(r[k:i]), "(\"«"))
		day := len(word) <= 2 && strings.IndexFunc(word, func(c rune) bool { return !unicode.IsDigit(c) }) < 0
		if r[i] == '.' && (word == "" || day || matasAbbrevs[word]) {
			continue
		}
		if s := strings.TrimSpace(string(r[start : i+1])); s != "" {
			out = append(out, s)
		}
		start = j
	}
	if s := strings.TrimSpace(string(r[start:])); s != "" {
		out = append(out, s)
	}
	return out
}

// matasPieces reads a free text into sentences and list items under their headings: markdown
// headings, a label on its own line («Mål:»), or a label with its text («Goal: …»). A heading
// holds for the first block under it, a list or a paragraph, up to the next blank line: what
// follows is often a remark, not more goals.
func matasPieces(text string) []matasPiece {
	out := []matasPiece{}
	heading, held := "", false
	text = matasInlineHeadingRE.ReplaceAllString(strings.ReplaceAll(text, "\r", ""), "\n# ")
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			if held {
				heading, held = "", false
			}
			continue
		}
		if matasHeadingRE.MatchString(line) {
			var body string
			heading, body = matasSplitHeading(strings.Trim(matasHeadingRE.ReplaceAllString(line, ""), "* "))
			held = false
			if body == "" {
				continue
			}
			line = body
		} else if m := matasLabelRE.FindStringSubmatch(line); m != nil {
			name, rest := strings.TrimSpace(m[1]), strings.TrimSpace(m[2])
			switch {
			case matasHeadingKind(name) != "":
				heading, held = name, false
				if rest == "" {
					continue
				}
				line = rest
			case rest == "" && len(strings.Fields(name)) <= 4:
				heading, held = name, false
				continue
			}
		}
		held = heading != ""
		if b := matasBulletRE.FindString(line); b != "" {
			out = append(out, matasPiece{heading, strings.TrimSpace(line[len(b):])})
			continue
		}
		for _, s := range matasSentences(line) {
			out = append(out, matasPiece{heading, s})
		}
	}
	return out
}

func matasHasCue(text string, cues []string) bool {
	t := matasNorm(text)
	return slices.ContainsFunc(cues, func(c string) bool { return matasWordIn(t, c) })
}

// matasDateIn finds the first full date in a text. A day and month without a year take the year
// of anchor (when the text was said), or the next one if the date would fall before it; with no
// anchor such a date is skipped. A month alone («inden august») is never a date.
func matasDateIn(text, anchor string) (string, bool) {
	valid := func(y int, m time.Month, d int) (string, bool) {
		t := time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
		if t.Month() != m || t.Day() != d {
			return "", false
		}
		return t.Format("2006-01-02"), true
	}
	atoi := func(s string) int { n, _ := strconv.Atoi(s); return n }
	if m := matasDateISORE.FindStringSubmatch(text); m != nil {
		return valid(atoi(m[1]), time.Month(atoi(m[2])), atoi(m[3]))
	}
	if m := matasDateNumRE.FindStringSubmatch(text); m != nil {
		return valid(atoi(m[3]), time.Month(atoi(m[2])), atoi(m[1]))
	}
	if m := matasDateMonthRE.FindStringSubmatch(text); m != nil {
		return valid(atoi(m[3]), matasMonths[strings.ToLower(m[1])], atoi(m[2]))
	}
	if m := matasDateDayRE.FindStringSubmatch(text); m != nil {
		month := matasMonths[strings.ToLower(m[2])]
		if m[3] != "" {
			return valid(atoi(m[3]), month, atoi(m[1]))
		}
		a := strings.TrimSpace(anchor)
		if len(a) > 10 {
			a = a[:10]
		}
		said, err := time.Parse("2006-01-02", a)
		if err != nil {
			return "", false
		}
		day, ok := valid(said.Year(), month, atoi(m[1]))
		if ok && day < said.Format("2006-01-02") {
			day, ok = valid(said.Year()+1, month, atoi(m[1]))
		}
		return day, ok
	}
	return "", false
}

// matasSuggester collects suggestions per field, without repeats: the same text from two places
// is one suggestion with both sources.
type matasSuggester struct {
	out   []matasSuggestion
	today string
	skip  map[string]bool // milestone dates the draft already has
}

func (s *matasSuggester) add(field, value, date, source string) {
	value = matasTruncate(strings.Trim(strings.TrimSpace(value), "*"), matasSuggestMaxRunes)
	if len([]rune(value)) < 8 {
		return
	}
	for i, x := range s.out {
		if x.Field == field && (matasNorm(x.Value) == matasNorm(value) || (field == "milestones" && x.Date == date)) {
			if !strings.Contains(x.Source, source) {
				s.out[i].Source += "; " + source
			}
			return
		}
	}
	limit := map[string]int{"goals": 3, "priorities": 3, "milestones": 5}[field]
	if s.count(field) >= limit {
		return
	}
	s.out = append(s.out, matasSuggestion{Field: field, Value: value, Date: date, Source: source})
}

func (s *matasSuggester) count(field string) int {
	n := 0
	for _, x := range s.out {
		if x.Field == field {
			n++
		}
	}
	return n
}

// text reads one free text: sections under a goal or priority heading, sentences with a cue, and
// sentences with a date from today on as milestones.
func (s *matasSuggester) text(text, source string) {
	for _, p := range matasPieces(text) {
		if strings.HasSuffix(p.Text, "?") {
			continue
		}
		at := source
		if p.Heading != "" {
			at += ", afsnittet «" + strings.Trim(p.Heading, "*:# ") + "»"
		}
		switch kind := matasHeadingKind(p.Heading); {
		case kind != "":
			s.add(kind, p.Text, "", at)
		case matasHasCue(p.Text, matasGoalCues):
			s.add("goals", p.Text, "", at)
		case matasHasCue(p.Text, matasPriorityCues):
			s.add("priorities", p.Text, "", at)
		}
		if day, ok := matasDateIn(p.Text, ""); ok && day >= s.today && !s.skip[day] {
			s.add("milestones", p.Text, day, at)
		}
	}
}

// post reads one released memory post: a goal or priority by its cue, a milestone by its date.
func (s *matasSuggester) post(p matasMemoryPost) {
	at := p.ID + " (" + matasPostSource(p) + ")"
	switch {
	case matasHasCue(p.Text, matasGoalCues):
		s.add("goals", p.Text, "", at)
	case matasHasCue(p.Text, matasPriorityCues):
		s.add("priorities", p.Text, "", at)
	}
	if day, ok := matasDateIn(p.Text, p.SaidAt); ok && day >= s.today && !s.skip[day] {
		s.add("milestones", p.Text, day, at)
	}
}

// firstSentence suggests the opening sentence of a description as a goal, when nothing else did:
// it says what the project is for, and the owner decides whether that is the goal.
func (s *matasSuggester) firstSentence(text, source string) {
	if s.count("goals") > 0 {
		return
	}
	for _, p := range matasPieces(text) {
		if matasHeadingKind(p.Heading) == "priorities" || strings.HasSuffix(p.Text, "?") || strings.HasSuffix(p.Text, ":") || len(strings.Fields(p.Text)) < 4 {
			continue
		}
		s.add("goals", p.Text, "", source+", første sætning (ingen sætning om mål)")
		return
	}
}

// matasSuggestPosts: the released memory that holds now and was decided or recorded. Proposals
// are left out (nobody with the right has said them yet), and so are risks, which the draft
// already lists, and open questions.
func matasSuggestPosts(posts []matasMemoryPost) []matasMemoryPost {
	out := []matasMemoryPost{}
	for _, hit := range matasSearchPosts(posts, matasMemoryQuery{View: "current"}) {
		p := hit.Post
		if p.Type == "fact" || p.Type == "constraint" || (p.Type == "decision" && (p.Status == "decision" || p.Status == "confirmed")) {
			out = append(out, p)
		}
	}
	return out
}

// matasClickUpDescription is the description of the ClickUp task the intake links, from the
// portfolio view the diamond sync renders (read-only; ClickUp itself is never called). Missing
// file or task: no text.
func matasClickUpDescription(m map[string]json.RawMessage) string {
	id, link := strings.TrimSpace(metaString(m, "pf_clickup_id")), strings.TrimSpace(metaString(m, "pf_clickup_url"))
	if id == "" && link == "" {
		return ""
	}
	path := strings.TrimSpace(os.Getenv(matasPortfolioViewEnv))
	if path == "" {
		path = matasPortfolioViewDefault
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var view struct {
		Rows []struct {
			Source      string `json:"source"`
			ID          string `json:"id"`
			URL         string `json:"url"`
			Description string `json:"description"`
		} `json:"rows"`
	}
	if json.Unmarshal(raw, &view) != nil {
		return ""
	}
	for _, r := range view.Rows {
		if r.Source == "clickup" && ((id != "" && r.ID == id) || (link != "" && strings.TrimSuffix(r.URL, "/") == strings.TrimSuffix(link, "/"))) {
			return strings.TrimSpace(r.Description)
		}
	}
	return ""
}

// matasSuggest reads the project's description, its ClickUp task's description and its released
// memory (when the caller may read it) into suggestions for goals, priorities and milestones.
func matasSuggest(description, clickup string, posts []matasMemoryPost, skip map[string]bool, now time.Time) []matasSuggestion {
	s := &matasSuggester{out: []matasSuggestion{}, today: now.Format("2006-01-02"), skip: skip}
	const desc, task = "Multica: projektbeskrivelsen", "ClickUp: opgavens beskrivelse"
	s.text(description, desc)
	if matasNorm(clickup) != matasNorm(description) {
		s.text(clickup, task)
	}
	for _, p := range matasSuggestPosts(posts) {
		s.post(p)
	}
	s.firstSentence(description, desc)
	s.firstSentence(clickup, task)
	slices.SortStableFunc(s.out, func(a, b matasSuggestion) int {
		order := map[string]int{"goals": 0, "priorities": 1, "milestones": 2}
		if order[a.Field] != order[b.Field] {
			return order[a.Field] - order[b.Field]
		}
		return strings.Compare(a.Date, b.Date)
	})
	return s.out
}
