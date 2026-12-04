"use strict";

// Work in display-encoded luma and two opponent components (R-Y and B-Y).
// All three are in 8-bit code-value units until the LUT is serialized.
const Grade = (() => {
  const size = 33;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const luma = (r, g, b) => 0.2126*r + 0.7152*g + 0.0722*b;
  const mix = (a, b, t) => a + (b-a)*t;
  const moments = () => ({ n: 0, r: 0, b: 0, energy: 0 });

  function add(m, r, b, weight) {
    m.n += weight;
    m.r += weight*r;
    m.b += weight*b;
    m.energy += weight*(r*r + b*b);
  }

  function analyze(bytes) {
    const histogram = new Float64Array(256);
    const bands = Array.from({length: 7}, moments);
    const all = moments();
    for (let i = 0; i < bytes.length; i += 4) {
      const weight = bytes[i+3]/255;
      if (!weight) continue;
      const y = luma(bytes[i], bytes[i+1], bytes[i+2]);
      const r = bytes[i]-y, b = bytes[i+2]-y;
      histogram[Math.round(y)] += weight;
      add(all, r, b, weight);
      const pos = clamp(y*6/255, 0, 6);
      const index = Math.floor(pos);
      add(bands[index], r, b, weight*(1-(pos-index)));
      if (index < 6) add(bands[index+1], r, b, weight*(pos-index));
    }
    if (!all.n) throw new Error("Choose an image containing visible pixels.");
    const levels = [0.02, 0.10, 0.25, 0.5, 0.75, 0.90, 0.98];
    const quantiles = levels.map(q => {
      let sum = 0;
      for (let i = 0; i < 256; i++) {
        sum += histogram[i];
        if (sum >= q*all.n) return i;
      }
      return 255;
    });
    // A small global prior stabilizes sparsely populated shadow/highlight bands.
    const colors = bands.map(m => {
      const prior = 0.025;
      const n = m.n + all.n*prior;
      const r = (m.r + prior*all.r)/n, b = (m.b + prior*all.b)/n;
      const variance = Math.max(0, (m.energy + prior*all.energy)/n - r*r - b*b);
      return [r, b, Math.sqrt(variance)];
    });
    return {quantiles, colors};
  }

  function toneKnots(source, target) {
    const points = [[0, 0]];
    for (let i = 0; i < source.length;) {
      const x = source[i];
      let sum = 0, count = 0;
      do { sum += target[i++]; count++; } while (i < source.length && source[i] === x);
      if (x > 0 && x < 255) points.push([x, sum/count]);
    }
    points.push([255, 255]);
    return points;
  }

  function bandColor(colors, y) {
    const pos = clamp(y*6/255, 0, 6);
    const i = Math.floor(pos), next = Math.min(i+1, 6);
    return colors[i].map((v, c) => mix(v, colors[next][c], pos-i));
  }

  function analyzeRegions(frame, points) {
    const grid = 24;
    const bytes = new Uint8ClampedArray(points.length*grid*grid*4);
    const radius = regionRadius(frame);
    let offset = 0;
    for (const point of points) {
      for (let row = 0; row < grid; row++) {
        const y = clamp(Math.round(point.y + radius*(2*(row+.5)/grid-1)), 0, frame.height-1);
        for (let col = 0; col < grid; col++) {
          const x = clamp(Math.round(point.x + radius*(2*(col+.5)/grid-1)), 0, frame.width-1);
          const start = 4*(y*frame.width+x);
          bytes.set(frame.data.subarray(start,start+4),offset);
          offset += 4;
        }
      }
    }
    return analyze(bytes);
  }

  const regionRadius = frame => Math.max(1,Math.min(frame.width,frame.height)*.05);

  function build(source, target, pairedRegions = false) {
    const knots = toneKnots(source.quantiles, target.quantiles);
    const rows = Array.from({length:256}, (_, y) => {
      const index = knots.findIndex((k, i) => i > 0 && k[0] >= y);
      const [x0, y0] = knots[index-1], [x1, y1] = knots[index];
      const tone = mix(y0, y1, (y-x0)/(x1-x0));
      // Small samples can have a narrow range. Bound their influence on the full frame.
      const mapped = pairedRegions ? clamp(tone,y-46,y+46) : tone;
      const a = bandColor(source.colors, y), b = bandColor(target.colors, mapped);
      const gain = pairedRegions ? clamp((b[2]+4)/(a[2]+4),.65,1.55) :
        clamp((b[2]+4)/(a[2]+4),.15,2.8);
      const red = b[0]-gain*a[0], blue = b[1]-gain*a[1];
      return [mapped-y,gain,pairedRegions ? clamp(red,-24,24) : red,
        pairedRegions ? clamp(blue,-24,24) : blue];
    });
    const table = new Float32Array(size**3*3);
    let offset = 0;
    for (let bi = 0; bi < size; bi++) {
      for (let gi = 0; gi < size; gi++) {
        for (let ri = 0; ri < size; ri++) {
          const r = ri*255/(size-1), g = gi*255/(size-1), b = bi*255/(size-1);
          const y = luma(r, g, b), index = Math.min(255, Math.floor(y));
          const next = rows[Math.min(255, index+1)];
          const [shift, gain, castR, castB] = rows[index].map((v,c) => mix(v,next[c],y-index));
          const level = clamp(y+shift, 0, 255);
          const red = gain*(r-y)+castR, blue = gain*(b-y)+castB;
          const green = -(0.2126*red + 0.0722*blue)/0.7152;
          // Compress chroma along its hue direction as it reaches the gamut edge.
          const scale = Math.min(1, (255-level)/Math.max(1e-10,red,green,blue),
            level/Math.max(1e-10,-red,-green,-blue));
          for (const c of [red,green,blue]) table[offset++] = (level+scale*c)/255;
        }
      }
    }
    return table;
  }

  // Preview by trilinearly interpolating the same 33-point lattice Resolve imports.
  function preview(table, input, output, strength) {
    for (let i = 0; i < input.length; i += 4) {
      const r = input[i]*(size-1)/255, g = input[i+1]*(size-1)/255, b = input[i+2]*(size-1)/255;
      const x = Math.min(size-2,Math.floor(r)), y = Math.min(size-2,Math.floor(g)), z = Math.min(size-2,Math.floor(b));
      const base = 3*(x+size*(y+size*z)), row = 3*size, plane = row*size;
      for (let c = 0; c < 3; c++) {
        const j = base+c;
        const low = mix(mix(table[j],table[j+3],r-x),mix(table[j+row],table[j+row+3],r-x),g-y);
        const k = j+plane;
        const high = mix(mix(table[k],table[k+3],r-x),mix(table[k+row],table[k+row+3],r-x),g-y);
        output[i+c] = mix(input[i+c],255*mix(low,high,b-z),strength);
      }
      output[i+3] = input[i+3];
    }
  }

  function cube(table, strength) {
    const lines = ['TITLE "Stillmatch"', 'LUT_3D_SIZE '+size, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
    for (let n = 0; n < size**3; n++) {
      const rgb = [n%size,Math.floor(n/size)%size,Math.floor(n/(size*size))];
      lines.push(rgb.map((v,c) => mix(v/(size-1),table[3*n+c],strength).toFixed(7)).join(' '));
    }
    return lines.join('\n')+'\n';
  }
  return {analyze, analyzeRegions, regionRadius, build, preview, cube};
})();
