export const amplitude = db => 10**(db/20);

export function stereoBalance(gain,pan,mono) {
  const level=amplitude(gain);
  if (!mono) return [level*(1-Math.max(0,pan)),level*(1+Math.min(0,pan))];
  const angle=(pan+1)*Math.PI/4;
  return [level*Math.cos(angle),level*Math.sin(angle)];
}
