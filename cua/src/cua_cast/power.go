package main

// powerKeeper 在有画面订阅者期间保持屏幕唤醒并阻止空闲息屏。实现幂等：
// 重复 setActive(true/false) 不会重复持有或提前释放断言。
type powerKeeper interface {
	setActive(active bool)
}

type noopPowerKeeper struct{}

func (noopPowerKeeper) setActive(bool) {}

var _ powerKeeper = noopPowerKeeper{}
