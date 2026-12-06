import { beforeEach, describe, expect, it, vi } from "vitest";

const { axiosGet } = vi.hoisted(() => ({ axiosGet: vi.fn() }));
vi.mock("axios", () => ({ default: { get: axiosGet } }));

const { matchTrace } = await import("./maps.service.js");

describe("matchTrace", () => {
  beforeEach(() => vi.clearAllMocks());

  it("uses capture accuracy and asks OSRM to preserve gaps", async () => {
    axiosGet.mockResolvedValue({ data: {
      code: "Ok",
      matchings: [{ confidence: 0.9, geometry: { coordinates: [[80.1, 13.1], [80.2, 13.2]] } }],
    } });

    const result = await matchTrace([
      { lat: 13.1, lng: 80.1, accuracy: 12, timestamp: 100 },
      { lat: 13.2, lng: 80.2, accuracy: 40, timestamp: 130 },
    ]);

    expect(result).toEqual([[{ lat: 13.1, lng: 80.1 }, { lat: 13.2, lng: 80.2 }]]);
    expect(axiosGet.mock.calls[0]![1].params).toMatchObject({
      gaps: "split",
      geometries: "geojson",
      radiuses: "12;40",
      timestamps: "100;130",
    });
  });

  it("rejects low-confidence matches so callers can use verified GPS", async () => {
    axiosGet.mockResolvedValue({ data: {
      code: "Ok",
      matchings: [{ confidence: 0.1, geometry: { coordinates: [[80.1, 13.1], [80.2, 13.2]] } }],
    } });

    await expect(matchTrace([
      { lat: 13.1, lng: 80.1 },
      { lat: 13.2, lng: 80.2 },
    ])).rejects.toThrow("confidence was too low");
  });
});
