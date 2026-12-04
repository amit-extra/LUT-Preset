"use strict";

const Lightroom = (() => {
  const clamp = (n, low, high) => Math.max(low, Math.min(high, n));
  const levels = [0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98];
  // Reference-only estimates assume a neutral, moderately colorful SDR photo.
  const baseline = [15, 41, 78, 128, 178, 215, 241];

  function colorSpread(bytes) {
    let weight = 0, red = 0, blue = 0, energy = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const w = bytes[i+3]/255, r = bytes[i]-bytes[i+1], b = bytes[i+2]-bytes[i+1];
      red += w*r;
      blue += w*b;
      energy += w*(r*r+b*b);
      weight += w;
    }
    return Math.sqrt(Math.max(0, energy/weight-(red/weight)**2-(blue/weight)**2));
  }

  function quantiles(bytes, saturation) {
    const bins = Array.from({length:3}, () => new Float64Array(256));
    let total = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      const w = bytes[i+3]/255;
      if (!w) continue;
      const y = 0.2126*bytes[i]+0.7152*bytes[i+1]+0.0722*bytes[i+2];
      for (let c = 0; c < 3; c++) {
        const value = y+(bytes[i+c]-y)*saturation;
        bins[c][clamp(Math.round(value),0,255)] += w;
      }
      total += w;
    }
    return bins.map(hist => {
      let x = 0, sum = hist[0];
      return levels.map(q => {
        while (sum < total*q && x < 255) sum += hist[++x];
        return x;
      });
    });
  }

  function fit(source, reference) {
    const spread = source ? colorSpread(source) : 45;
    const saturation = Math.round(100*clamp((colorSpread(reference)+1)/(spread+1)-1,-1,1));
    const from = source ? quantiles(source,1+saturation/100) : [baseline,baseline,baseline];
    const to = quantiles(reference,1);
    const curves = from.map((channel,c) => {
      const points = [[0,0]];
      for (let i = 0; i < channel.length;) {
        const x = channel[i];
        let sum = 0, count = 0;
        do { sum += to[c][i++]; count++; } while (i < channel.length && channel[i] === x);
        if (x > 0 && x < 255) {
          const shift = clamp(sum/count-x,-80,80);
          points.push([x, x+0.85*shift]);
        }
      }
      points.push([255,255]);
      return points;
    });
    return {curves,saturation};
  }

  function atStrength(model, amount) {
    const curves = model.curves.map(points => points.map(([x,y]) => [x,Math.round(x+amount*(y-x))]));
    return {curves,saturation:Math.round(model.saturation*amount)};
  }

  function preview(settings, input, output) {
    const maps = settings.curves.map(points => {
      let j = 1;
      return Uint8ClampedArray.from({length:256}, (_, x) => {
        while (points[j][0] < x) j++;
        const [x0,y0] = points[j-1], [x1,y1] = points[j];
        return y0+(y1-y0)*(x-x0)/(x1-x0);
      });
    });
    const gain = 1+settings.saturation/100;
    for (let i = 0; i < input.length; i += 4) {
      const y = 0.2126*input[i]+0.7152*input[i+1]+0.0722*input[i+2];
      for (let c = 0; c < 3; c++) {
        output[i+c] = maps[c][clamp(Math.round(y+(input[i+c]-y)*gain),0,255)];
      }
      output[i+3] = input[i+3];
    }
  }

  function xmp(settings, name) {
    const escaped = name.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
    const sequence = (suffix,points) => {
      const tag = "crs:ToneCurvePV2012"+suffix;
      const list = points.map(([x,y]) => "        <rdf:li>"+x+", "+y+"</rdf:li>").join("\n");
      return "    <"+tag+"><rdf:Seq>\n"+list+"\n    </rdf:Seq></"+tag+">";
    };
    const curves = ["Red","Green","Blue"].map((channel,c) => sequence(channel,settings.curves[c]));
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
      '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
      '  <rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"',
      '    crs:PresetType="Normal" crs:UUID="'+crypto.randomUUID().replaceAll("-","").toUpperCase()+'"',
      '    crs:Version="11.3" crs:ProcessVersion="11.0" crs:HasSettings="True" crs:SupportsAmount="False"',
      '    crs:SupportsColor="True" crs:SupportsMonochrome="False" crs:SupportsNormalDynamicRange="True"',
      '    crs:SupportsHighDynamicRange="False" crs:SupportsSceneReferred="True" crs:SupportsOutputReferred="True"',
      '    crs:ToneCurveName2012="Custom" crs:Saturation="'+settings.saturation+'">',
      '    <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">'+escaped+'</rdf:li></rdf:Alt></crs:Name>',
      '    <crs:Group><rdf:Alt><rdf:li xml:lang="x-default">Stillmatch</rdf:li></rdf:Alt></crs:Group>',
      sequence("",[[0,0],[255,255]]), ...curves,
      '  </rdf:Description>','</rdf:RDF>','</x:xmpmeta>',''
    ].join("\n");
  }
  return {fit,atStrength,preview,xmp};
})();
