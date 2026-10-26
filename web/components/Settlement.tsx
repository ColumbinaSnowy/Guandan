import { PLACE_NAMES, rankName, type ClientMessage, type PlayerView } from '../../src';

const TEAM_NAMES = ['队伍A', '队伍B'];

/** 结算页：名次、各队升了几级、双方当前级数、「下一局」 */
export function Settlement({ view, send }: { view: PlayerView; send(msg: ClientMessage): void }) {
  const result = view.lastResult;
  const round = view.round;
  if (!result || !round) return null;
  const mySeat = view.you.seat;
  const me = mySeat === null ? null : view.seats[mySeat];
  const over = view.phase === 'matchOver';
  const waiting = view.seats.filter((s) => s.kind === 'human' && !s.ready).map((s) => s.name);

  return (
    <div class="modal-backdrop">
      <div class="modal settlement">
        <div class="modal-title">{over ? `比赛结束：${TEAM_NAMES[result.winnerTeam]} 过 A 获胜！` : `第 ${view.roundNo} 局结果`}</div>
        <div class="places">
          {round.finishOrder.map((seat, i) => (
            <div key={seat} class={`place team${seat % 2}`}>
              <span class={i === 0 ? 'seal stamp' : 'place-name'}>{PLACE_NAMES[i]}</span>
              <span class="place-player">{view.seats[seat].name}</span>
            </div>
          ))}
        </div>
        <div class="team-results">
          {[0, 1].map((t) => {
            const won = result.winnerTeam === t;
            const attempt = result.aceAttempts.find((a) => a.team === t && !a.success);
            return (
              <div key={t} class={`team-result team${t}`}>
                <div class="team-result-name">{TEAM_NAMES[t]}（座位{t + 1}、{t + 3}）</div>
                <div class={`team-result-up${won ? '' : ' lost'}`}>
                  {won && !over ? `升 ${result.levelUp} 级` : won ? '过 A！' : '未升级'}
                </div>
                <div>
                  当前打 <b>{rankName(view.match.levels[t])}</b>
                </div>
                {attempt && <div class="muted">打 A 失败（累计 {attempt.failures} 次{attempt.reset ? '，退回' : ''}）</div>}
              </div>
            );
          })}
        </div>
        {!over && <div class="muted">下一局打 {rankName(result.nextLevel)}</div>}
        {me && (
          <button class={`btn ${me.ready ? '' : 'primary'} big`} onClick={() => send({ t: 'ready', ready: !me.ready })}>
            {me.ready ? '取消准备' : over ? '再来一场' : '下一局'}
          </button>
        )}
        {waiting.length > 0 && <div class="muted">等待：{waiting.join('、')}</div>}
      </div>
    </div>
  );
}
