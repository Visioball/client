export function hueColor(angle: number) {
  const distanceFromTop = Math.min(angle, 360 - angle);
  const saturation = Math.max(0, Math.min(1, (distanceFromTop - 8) / 12));
  const hue = angle < 20 ? 0 : angle > 340 ? 360 : (angle - 20) * 360 / 320;
  const channel = (offset: number) => {
    const position = (offset + hue / 60) % 6;
    const fullColor = 1 - Math.max(0, Math.min(position, 4 - position, 1));
    return Math.round(255 * (1 - saturation + saturation * fullColor));
  };
  return { r: channel(5), g: channel(3), b: channel(1) };
}

export function hueFromPosition(x: number, y: number, size: number): number | null {
  const dx = x - size / 2;
  const dy = y - size / 2;
  if (Math.hypot(dx, dy) < 1) return null;
  return (Math.round(Math.atan2(dx, -dy) * 180 / Math.PI) + 360) % 360;
}
