/**
 * ExpeditionOverlay.tsx — everything the HUD layer shows of an expedition (#684 B), as one lazy
 * chunk: the reserves and the fork's cards in a run, what a wipeout cost, and the results.
 */
import './expeditionStrings';
import '../../styles/expedition.css';
import { ExpeditionResults, type ExpeditionResultsProps } from './ExpeditionResults';
import { ForkCards } from './ForkCards';
import { ReservesPanel } from './ReservesPanel';
import { WipeoutCost } from './WipeoutCost';

type Props = { part: 'hud' | 'wipeout' } | ({ part: 'results' } & ExpeditionResultsProps);

export default function ExpeditionOverlay(props: Props) {
  if (props.part === 'wipeout') return <WipeoutCost />;
  if (props.part === 'results') return <ExpeditionResults onAgain={props.onAgain} onNewRiver={props.onNewRiver} onReturnToMenu={props.onReturnToMenu} />;
  return (
    <>
      <ReservesPanel />
      <ForkCards />
    </>
  );
}
