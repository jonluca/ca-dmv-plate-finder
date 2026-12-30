import { memo, useId } from "react";
import { formatPlateForDisplay } from "~/plateRules";

// Centerlines of the stamped characters. Every die takes up one slot,
// including narrow letters like I. "/" is the DMV's half-space.
const dies: Record<string, string> = {
  A: "M0 74 13 1H17L30 74M5 51H25",
  B: "M0 0H18Q30 0 30 13V24Q30 36 17 36H0M17 36Q30 36 30 49V61Q30 74 18 74H0V0",
  C: "M30 16V11Q30 0 19 0H11Q0 0 0 11V63Q0 74 11 74H19Q30 74 30 63V58",
  D: "M0 0H14Q30 0 30 17V57Q30 74 14 74H0Z",
  E: "M30 0H0V74H30M0 36H24",
  F: "M30 0H0V74M0 36H24",
  G: "M30 15V11Q30 0 19 0H11Q0 0 0 11V63Q0 74 11 74H19Q30 74 30 63V41H19",
  H: "M0 0V74M30 0V74M0 36H30",
  I: "M4 0H26M15 0V74M4 74H26",
  J: "M30 0V62Q30 74 18 74H12Q0 74 0 62V55",
  K: "M0 0V74M30 0 0 42M12 26 30 74",
  L: "M0 0V74H30",
  M: "M-1 74V0L15 45 31 0V74",
  N: "M0 74V0L30 74V0",
  O: "M12 0H18Q30 0 30 12V62Q30 74 18 74H12Q0 74 0 62V12Q0 0 12 0Z",
  P: "M0 74V0H18Q30 0 30 12V26Q30 38 18 38H0",
  Q: "M12 0H18Q30 0 30 12V60Q30 72 18 72H12Q0 72 0 60V12Q0 0 12 0ZM18 58 32 75",
  R: "M0 74V0H18Q30 0 30 12V25Q30 37 18 37H0M14 37 30 74",
  S: "M30 15V11Q30 0 19 0H11Q0 0 0 11V20Q0 28 7 32L23 42Q30 46 30 54V63Q30 74 19 74H11Q0 74 0 63V58",
  T: "M-1 0H31M15 0V74",
  U: "M0 0V62Q0 74 12 74H18Q30 74 30 62V0",
  V: "M0 0 14 74H16L30 0",
  W: "M-3 0 4 74 15 32 26 74 33 0",
  X: "M0 0 30 74M30 0 0 74",
  Y: "M0 0 15 37 30 0M15 37V74",
  Z: "M0 0H30V5L0 69V74H30",
  1: "M3 13 16 0V74M4 74H28",
  2: "M0 15V11Q0 0 11 0H19Q30 0 30 11V20Q30 27 25 34L4 60Q0 65 0 70V74H30",
  3: "M0 13V11Q0 0 11 0H19Q30 0 30 11V23Q30 36 17 36H10M17 36Q30 36 30 49V63Q30 74 19 74H11Q0 74 0 63V60",
  4: "M23 74V0H19L-1 46V51H32",
  5: "M29 0H1V33L6 30H18Q30 30 30 42V63Q30 74 19 74H11Q0 74 0 63V59",
  6: "M28 0H21Q0 0 0 33V63Q0 74 11 74H19Q30 74 30 63V43Q30 32 19 32H11Q0 32 0 43",
  7: "M0 0H30V7L10 74",
  8: "M12 36Q0 36 0 24V11Q0 0 11 0H19Q30 0 30 11V24Q30 36 18 36H12Q0 36 0 48V63Q0 74 11 74H19Q30 74 30 63V48Q30 36 18 36",
  9: "M2 74H9Q30 74 30 41V11Q30 0 19 0H11Q0 0 0 11V31Q0 42 11 42H19Q30 42 30 31",
};

const Lettering = memo(function Lettering({ text, pitch }: { text: string; pitch: number }) {
  const width = (text.length - (text.match(/\//g)?.length ?? 0) / 2) * pitch;
  let x = -width / 2 + pitch / 2 - 15;
  return Array.from(text, (letter) => {
    const position = x;
    x += letter === "/" ? pitch / 2 : pitch;
    return dies[letter] ? <path key={position} d={dies[letter]} transform={`translate(${position} 0)`} /> : null;
  });
});

export const LegacyPlate = memo(function LegacyPlate({ plate }: { plate: string }) {
  const id = useId();
  return (
    <svg className="legacy-plate" viewBox="0 0 400 200" role="img" aria-label={`California plate preview, ${formatPlateForDisplay(plate)}`}>
      <defs>
        <linearGradient id={id + "-enamel"} x2=".23" y2="1">
          <stop stopColor="#343432" />
          <stop offset=".53" stopColor="#212120" />
          <stop offset="1" stopColor="#191918" />
        </linearGradient>
        <linearGradient id={id + "-gold"} x2=".1" y2="1">
          <stop stopColor="#ffce4b" />
          <stop offset="1" stopColor="#ffb821" />
        </linearGradient>
        <filter id={id + "-grain"}>
          <feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="3" stitchTiles="stitch" />
        </filter>
        <g id={id + "-mount"}>
          <rect x="-9" y="-3.5" width="18" height="9" rx="4.5" fill="#ffffff50" />
          <rect x="-9" y="-5" width="18" height="9" rx="4.5" fill="#0e0e0d" />
          <rect x="-8" y="-2.5" width="16" height="6" rx="3" fill="#dad8cf" />
        </g>
        <g id={id + "-stamp"} fill="none" strokeLinejoin="round" strokeLinecap="square">
          <g transform="translate(200 23) scale(.304 .276)" strokeWidth="11">
            <Lettering text="CALIFORNIA" pitch={55} />
          </g>
          <g transform="translate(200 69) scale(1 1.12)" strokeWidth="10.6">
            <Lettering text={plate} pitch={plate.length < 7 ? 55 : 50} />
          </g>
        </g>
      </defs>
      <rect x="1" y="1" width="398" height="198" rx="16" stroke="#111" strokeWidth="2" fill={`url(#${id}-enamel)`} />
      <g fill="none">
        <rect x="2" y="2" width="396" height="195" rx="15" stroke="#ffffff50" />
        <rect x="9" y="10" width="382" height="182" rx="10" stroke="#121211" strokeWidth="4" />
        <rect x="9" y="8" width="382" height="182" rx="10" stroke="#ffffff42" strokeWidth="3" />
        <rect x="9" y="9" width="382" height="182" rx="10" stroke="#2b2b29" strokeWidth="3" />
      </g>
      {[75, 325].flatMap((x) => [21, 179].map((y) => <use key={x + "-" + y} href={`#${id}-mount`} x={x} y={y} />))}
      <use href={"#" + id + "-stamp"} y="2.7" stroke="#080808" />
      <use href={"#" + id + "-stamp"} y="1.2" stroke="#92500b" />
      <use href={"#" + id + "-stamp"} y="-.8" stroke="#ffe497" />
      <use href={"#" + id + "-stamp"} stroke={`url(#${id}-gold) #ffc337`} />
      <rect x="2" y="2" width="396" height="196" rx="14" filter={`url(#${id}-grain)`} opacity=".085" />
    </svg>
  );
});
