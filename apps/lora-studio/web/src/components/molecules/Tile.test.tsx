import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Tile } from "./Tile";

describe("Tile busy state", () => {
  it("blurs the image it is replacing and sweeps over the frame", () => {
    const { container } = render(
      <Tile imageUrl="/renders/01.png" imageAlt="viewpoint: front" busy statusOverlay="Refining" />,
    );

    // The previous render stays on screen, blurred — a tile that emptied itself would
    // lose the only thing the user is judging the new version against.
    const image = screen.getByAltText("viewpoint: front");
    expect(image.className).toContain("blur-sm");
    expect(container.querySelector(".animate-sweep")).not.toBeNull();
    expect(screen.getByText("Refining")).toBeTruthy();
  });

  it("leaves a settled image untouched", () => {
    const { container } = render(<Tile imageUrl="/renders/01.png" imageAlt="viewpoint: front" />);

    expect(screen.getByAltText("viewpoint: front").className).not.toContain("blur-sm");
    expect(container.querySelector(".animate-sweep")).toBeNull();
  });

  it("sweeps an empty slot too, where there is no image to blur", () => {
    const { container } = render(<Tile imageUrl={null} imageAlt="Slot 03" placeholder="03" busy />);

    expect(screen.queryByAltText("Slot 03")).toBeNull();
    expect(container.querySelector(".animate-sweep")).not.toBeNull();
  });
});

describe("Tile frame", () => {
  it("draws artwork in the frame until an image exists, in the ratio the caller asks for", () => {
    const { container, rerender } = render(
      <Tile imageUrl={null} imageAlt="S01" ratio="portrait" artwork={<span data-testid="figure" />} />,
    );

    expect(screen.getByTestId("figure")).toBeTruthy();
    expect(container.querySelector(".aspect-\\[3\\/4\\]")).not.toBeNull();

    // An image replaces the artwork rather than sitting over it. Arriving while the tile
    // is on screen, the artwork holds until the image has loaded and set into place.
    rerender(<Tile imageUrl="/renders/01.png" imageAlt="S01" artwork={<span data-testid="figure" />} />);
    expect(container.querySelector(".aspect-square")).not.toBeNull();
    const image = screen.getByAltText("S01");
    fireEvent.load(image);
    fireEvent.animationEnd(image);
    expect(screen.queryByTestId("figure")).toBeNull();
  });
});

describe("Tile arrival", () => {
  it("sets an image that arrives while on screen into place, keeping the waiting layer until it loads", () => {
    const { container, rerender } = render(<Tile imageUrl={null} imageAlt="S03" placeholder="03" busy />);

    rerender(<Tile imageUrl="/renders/03.png" imageAlt="S03" placeholder="03" />);
    const image = screen.getByAltText("S03");
    // Not yet loaded: the image stays hidden and the sweep keeps saying "working".
    expect(image.className).toContain("opacity-0");
    expect(screen.getByTestId("tile-waiting-layer").querySelector(".animate-sweep")).not.toBeNull();

    fireEvent.load(image);
    expect(image.className).toContain("animate-tile-set");
    expect(image.className).not.toContain("opacity-0");
    expect(screen.getByTestId("tile-waiting-layer").className).toContain("animate-fade-out");

    fireEvent.animationEnd(image);
    expect(screen.queryByTestId("tile-waiting-layer")).toBeNull();
    expect(image.className).not.toContain("animate-tile-set");
    expect(container.querySelector(".animate-sweep")).toBeNull();
  });

  it("draws stored images at once, and a newer version of an image without the arrival", () => {
    const { rerender } = render(<Tile imageUrl="/renders/04.png" imageAlt="S04" />);
    expect(screen.queryByTestId("tile-waiting-layer")).toBeNull();
    expect(screen.getByAltText("S04").className).not.toContain("opacity-0");

    rerender(<Tile imageUrl="/renders/04-v2.png" imageAlt="S04" />);
    expect(screen.queryByTestId("tile-waiting-layer")).toBeNull();
    expect(screen.getByAltText("S04").className).not.toContain("opacity-0");
  });

  it("plays the arrival on mount when the caller says the image has just arrived", () => {
    render(<Tile imageUrl="/uploads/ref-1.png" imageAlt="Reference 1" arrived />);
    const image = screen.getByAltText("Reference 1");
    expect(image.className).toContain("opacity-0");

    fireEvent.load(image);
    expect(image.className).toContain("animate-tile-set");
  });
});
