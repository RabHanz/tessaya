import { describe, expect, it } from "vite-plus/test";

import { findOutfit, outfitOf, outfitsOf } from "./wardrobe.ts";

describe("wardrobe", () => {
  it("dresses Tessaya in her black abaya until he picks, and keeps his pick", () => {
    expect(outfitOf("selvedge")).toBe("tessaya-abaya");
    expect(outfitOf("selvedge", "tessaya-jubah")).toBe("tessaya-jubah");
    expect(outfitOf("selvedge", "freya-maxi")).toBe("tessaya-abaya");
    expect(outfitOf("felt")).toBe("own");
    expect(outfitOf("someone-new", "tessaya-abaya")).toBe("own");
  });

  it("finds the outfit he names in that character's wardrobe only", () => {
    expect(findOutfit("selvedge", "put on your abaya")).toBe("tessaya-abaya");
    expect(findOutfit("selvedge", "the abaya with your headscarf")).toBe("tessaya-abaya-hijab");
    expect(findOutfit("selvedge", "your own clothes")).toBe("own");
    expect(findOutfit("felt", "wear the tracksuit")).toBe("own");
    expect(findOutfit("felt", "the coral maxi")).toBe("freya-maxi");
    expect(findOutfit("tweed", "tailcoat")).toBe("alfred-tailcoat");
    expect(findOutfit("felt", "your abaya")).toBeNull();
    expect(findOutfit("selvedge", "something lilac")).toBeNull();
    expect(findOutfit("selvedge", "tessaya-winter")).toBe("tessaya-winter");
    expect(outfitsOf("selvedge")[0]).toEqual({ id: "own", name: "own lilac jumper and skirt" });
  });
});
