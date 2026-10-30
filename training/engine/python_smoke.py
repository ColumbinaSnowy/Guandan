"""Python 接口冒烟测试：training/.venv/Scripts/python training/engine/python_smoke.py

用随机合法动作打几场完整比赛，检查：
- 每一步都有合法动作，step 不报错，比赛能打完；
- observation 里只有自己的手牌，张数和 counts 对得上，不会泄露别人的牌；
- simulate 能跑。
"""
import random

import guandan_rs

rng = random.Random(7)
env = guandan_rs.Env(seed=1)
for match in range(5):
    env.reset(1000 + match)
    steps = 0
    while not env.match_over and env.rounds < 20:
        seat = env.actor
        actions = env.legal_actions()
        assert actions, f"座位 {seat} 没有合法动作（{env.phase}）"
        obs = env.observation(seat)
        assert len(obs["hand"]) == obs["counts"][seat]
        assert "hands" not in obs
        # 别人的牌不在自己的手牌里
        mine = set(obs["hand"])
        for other in range(4):
            if other != seat:
                assert not mine & set(env.observation(other)["hand"])
        kind, ids, ptype, rank = actions[rng.randrange(len(actions))]
        if kind in ("play", "tribute", "return"):
            assert set(ids) <= mine, (kind, ids)
        env.step(actions.index((kind, ids, ptype, rank)))
        steps += 1
    print(f"第 {match + 1} 场：{env.rounds} 局，{steps} 步，{'过 A 结束' if env.match_over else '打满 20 局'}")

print(guandan_rs.card_info(0), guandan_rs.card_info(52), guandan_rs.card_info(107))
for policy in ("random", "easy"):
    r = guandan_rs.simulate(4000, threads=24, policy=policy)
    print(f"simulate {policy}: {r['rounds']} 局，{r['rounds_per_second']:.0f} 局/秒")
print("OK")
