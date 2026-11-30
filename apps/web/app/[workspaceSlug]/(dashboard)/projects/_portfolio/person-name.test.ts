// @vitest-environment node
import { describe, expect, it } from "vitest";
import { maybeSamePerson, similarName } from "./person-name";

describe("maybeSamePerson", () => {
  it.each([
    ["Julie Volden", "Julie Ingemann Jensen", false],
    ["Daniel", "Daniel Laursen", true],
    ["julie volden", "Julie Volden", true],
    ["Julie Ingemann", "Julie Ingemann Jensen", true],
    ["Julie Ingemann Jensen", "Julie Ingemann", true],
    ["Daniel", "Danielle Hansen", false],
    ["Hansen", "Anna Hansen", false],
    ["Anna  Hansen ", "anna hansen", true],
    ["", "Anna Hansen", false],
  ])("%s / %s -> %s", (a, b, expected) => {
    expect(maybeSamePerson(a, b)).toBe(expected);
  });
});

describe("similarName", () => {
  it("does not flag a different person with the same first name", () => {
    expect(similarName("Julie Volden", ["Julie Ingemann Jensen"])).toBeNull();
  });
  it("does not count the name itself (Team page)", () => {
    expect(similarName("Anna Hansen", ["Anna Hansen"])).toBeNull();
    expect(similarName("Anna Hansen", ["Anna Hansen", "Anna"])).toBe("Anna");
  });
  it("prefers the same name in another case over a longer one", () => {
    expect(similarName("daniel", ["Daniel Laursen", "Daniel"])).toBe("Daniel");
    expect(similarName("Daniel", ["Julie Volden", "Daniel Laursen"])).toBe("Daniel Laursen");
  });
});
