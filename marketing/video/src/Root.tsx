import React from "react";
import { Composition } from "remotion";
import { Film } from "./Film";
import { ReleaseReel } from "./ReleaseReel";
import { AppOnlyReel } from "./AppOnlyReel";
import { FPS, TOTAL } from "./schedule";

export const Root: React.FC = () => (
  <>
    <Composition id="Film" component={Film} durationInFrames={TOTAL} fps={FPS} width={1920} height={1080} />
    <Composition id="ReleaseReel" component={ReleaseReel} durationInFrames={432} fps={24} width={1080} height={1920} />
    <Composition id="AppOnlyReel" component={AppOnlyReel} durationInFrames={384} fps={24} width={1080} height={1920} />
  </>
);
