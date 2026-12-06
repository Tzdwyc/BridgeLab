import { Component, type ReactNode } from 'react';
export default class TutorialBoundary extends Component<{children:ReactNode},{failed:boolean}> {
 state={failed:false};
 static getDerivedStateFromError(){return{failed:true};}
 render(){return this.state.failed?<section aria-label="课程加载状态"><h1>暂时无法打开课程</h1><p>请刷新后重试，已保存的牌局不受影响。</p><a href="#/home">返回单机游戏</a></section>:this.props.children;}
}
