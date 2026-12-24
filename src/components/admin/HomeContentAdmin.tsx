import { useState, useEffect } from 'react';
import { Save, Image, Link, FileImage, Loader2, Plus, X, Check, AlertCircle, Sparkles, Video, Film } from 'lucide-react';
import { getHomeContent, saveHomeContent, HomeContent, getPortfolioItems, PortfolioItem } from '../../data/store';
import { uploadImage, UploadError, checkVideoBitrate, uploadVideoDirectToOSS, uploadVideoWithAliyunMPS, UploadProgress } from '../../lib/ossUtils';
import { generateHeroSlideImage, ensureImageOnOSS } from '../../lib/aiGenerator';

export function HomeContentAdmin() {
  const [content, setContent] = useState<HomeContent>({
    heroTitle: '',
    heroGradientTitle: '',
    heroSubtitle: '',
    heroSlides: [],
    heroImage: '/images/hero-home.png',
    shareTitle: '大连柒子文化发展有限公司',
    shareDescription: '诚信立足 创新致远'
  });
  const [heroImageSource, setHeroImageSource] = useState<'upload' | 'url'>('upload');
  const [isLoading, setIsLoading] = useState(false);
  const [editingSlideIndex, setEditingSlideIndex] = useState<number | null>(null);
  const [slideImageSource, setSlideImageSource] = useState<'upload' | 'url'>('upload');
  const [slideVideoSource, setSlideVideoSource] = useState<'upload' | 'url'>('upload');
  const [imageUploadStatus, setImageUploadStatus] = useState({
    phase: 'idle' as 'idle' | 'uploading' | 'done',
    progress: 0,
    message: ''
  });
  const [videoUploadStatus, setVideoUploadStatus] = useState({
    phase: 'idle' as 'idle' | 'checking' | 'compressing' | 'uploading' | 'done',
    progress: 0,
    message: ''
  });
  const [heroImageUploadStatus, setHeroImageUploadStatus] = useState({
    phase: 'idle' as 'idle' | 'uploading' | 'done',
    progress: 0,
    message: ''
  });
  const [portfolioItems, setPortfolioItems] = useState<PortfolioItem[]>([]);
  const [isGeneratingSlide, setIsGeneratingSlide] = useState<number | null>(null);
  const [slideGenMessage, setSlideGenMessage] = useState('');

  useEffect(() => {
    const loadContent = async () => {
      try {
        const [homeContent, items] = await Promise.all([
          getHomeContent(),
          getPortfolioItems()
        ]);
        setContent(homeContent);
        setPortfolioItems(items.filter(item => !item.hidden));
      } catch (error) {
        console.error('Failed to load home content', error);
      }
    };
    
    loadContent();
  }, []);

  // 切换编辑中的轮播项时清空上一次的上传状态
  useEffect(() => {
    setImageUploadStatus({ phase: 'idle', progress: 0, message: '' });
    setVideoUploadStatus({ phase: 'idle', progress: 0, message: '' });
  }, [editingSlideIndex]);

  const handleImageUpload = async (file: File, slideIndex?: number, isHeroImage?: boolean, forceLocal: boolean = false) => {
    setIsLoading(true);
    const fileSizeKB = (file.size / 1024).toFixed(1);
    
    const setStatus = isHeroImage ? setHeroImageUploadStatus : setImageUploadStatus;
    
    setStatus({ 
      phase: 'uploading', 
      progress: 0, 
      message: `正在上传图片 (${fileSizeKB}KB)...` 
    });

    try {
      const result = await uploadImage(file, (progress) => {
        setStatus({ ...progress, phase: progress.phase === 'uploading' ? 'uploading' : 'uploading' });
      }, forceLocal);
      
      const url = result.url;
      if (isHeroImage) {
        setContent(prev => ({ ...prev, heroImage: url }));
      } else if (slideIndex !== undefined) {
        const newSlides = [...content.heroSlides];
        newSlides[slideIndex] = { ...newSlides[slideIndex], img: url };
        setContent(prev => ({ ...prev, heroSlides: newSlides }));
      }
      
      setStatus(prev => ({ 
        ...prev,
        phase: 'done', 
        progress: 100 
      }));
    } catch (error) {
      const uploadError = error as UploadError;
      setStatus({ 
        phase: 'done', 
        progress: 0, 
        message: `上传失败: ${uploadError.message}` 
      });
      
      if (uploadError.ossError) {
        const useLocal = confirm(
          `${uploadError.message}\n\n是否使用本地存储？`
        );
        if (useLocal) {
          await handleImageUpload(file, slideIndex, isHeroImage, true);
        }
      } else {
        alert(uploadError.message);
      }
    } finally {
      setIsLoading(false);
    }
  };

  // 轮播视频上传：低码率直传 OSS，高码率走阿里云 MPS 云端压缩
  const handleSlideVideoUpload = async (file: File, slideIndex: number) => {
    setIsLoading(true);
    setVideoUploadStatus({ phase: 'checking', progress: 0, message: '正在检测视频码率...' });

    const updateProgress = (progress: UploadProgress) => {
      setVideoUploadStatus({
        phase: progress.phase,
        progress: progress.progress,
        message: progress.message
      });
    };

    try {
      const check = await checkVideoBitrate(file);
      let result;
      if (check.decision === 'direct_oss') {
        setVideoUploadStatus({ phase: 'uploading', progress: 0, message: '码率符合要求，正在上传视频...' });
        result = await uploadVideoDirectToOSS(file, updateProgress);
      } else {
        setVideoUploadStatus({
          phase: 'compressing',
          progress: 0,
          message: `码率 ${check.bitrateKbps ?? '未知'}kbps 超过 ${check.resolutionLabel} 档目标 ${check.targetBitrateKbps}kbps，正在使用阿里云云端压缩...`
        });
        result = await uploadVideoWithAliyunMPS(
          file,
          {
            targetBitrateKbps: check.targetBitrateKbps,
            originalBitrateKbps: check.bitrateKbps,
            width: check.width,
            height: check.height,
          },
          updateProgress
        );
      }

      const hadCover = !!content.heroSlides[slideIndex]?.img;
      let posterUrl = '';

      // 未设置封面时，自动截取视频首帧作为封面/加载占位（失败不影响上传结果）
      if (!hadCover) {
        setVideoUploadStatus({ phase: 'uploading', progress: 96, message: '视频上传完成，正在截取视频首帧作为封面...' });
        try {
          const snapshotRes = await fetch('/api/video/snapshots', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ videoUrl: result.url, firstFrame: true })
          });
          const snapshotData = await snapshotRes.json();
          if (snapshotData.success && snapshotData.urls && snapshotData.urls[0]) {
            posterUrl = snapshotData.urls[0];
          }
        } catch (snapshotError) {
          console.warn('自动截取轮播视频首帧失败:', snapshotError);
        }
      }

      setContent(prev => {
        const newSlides = [...prev.heroSlides];
        if (!newSlides[slideIndex]) return prev;
        const current = newSlides[slideIndex];
        newSlides[slideIndex] = {
          ...current,
          type: 'video',
          videoUrl: result.url,
          img: current.img || posterUrl
        };
        return { ...prev, heroSlides: newSlides };
      });

      const originalMB = (file.size / 1024 / 1024).toFixed(2);
      const compressedMB = result.compressed && result.compressedSizeKB
        ? (result.compressedSizeKB / 1024).toFixed(2)
        : null;
      setVideoUploadStatus({
        phase: 'done',
        progress: 100,
        message: compressedMB
          ? `视频压缩上传完成\n大小: ${originalMB}MB -> ${compressedMB}MB`
          : `视频上传完成\n大小: ${originalMB}MB`
      });
    } catch (error) {
      const uploadError = error as Error;
      setVideoUploadStatus({
        phase: 'done',
        progress: 0,
        message: `视频上传失败: ${uploadError.message}`
      });
    } finally {
      setIsLoading(false);
    }
  };

  const addSlide = () => {
    const newId = Math.max(...content.heroSlides.map(s => s.id), 0) + 1;
    const newSlide = { id: newId, img: '', label: '', title: '', type: 'image' as const };
    setContent(prev => ({
      ...prev,
      heroSlides: [...prev.heroSlides, newSlide]
    }));
    setEditingSlideIndex(content.heroSlides.length);
    setImageUploadStatus({ phase: 'idle', progress: 0, message: '' });
    setVideoUploadStatus({ phase: 'idle', progress: 0, message: '' });
  };

  const removeSlide = (index: number) => {
    setContent(prev => ({
      ...prev,
      heroSlides: prev.heroSlides.filter((_, i) => i !== index)
    }));
  };

  const updateSlide = (index: number, field: string, value: string | number) => {
    const newSlides = [...content.heroSlides];
    newSlides[index] = { ...newSlides[index], [field]: value };
    setContent(prev => ({ ...prev, heroSlides: newSlides }));
  };

  const handleSelectPortfolioItem = (index: number, portfolioId: number) => {
    const item = portfolioItems.find(p => p.id === portfolioId);
    if (item) {
      const newSlides = [...content.heroSlides];
      newSlides[index] = {
        ...newSlides[index],
        img: item.img,
        label: item.tag,
        title: item.title,
        portfolioId: item.id,
        ...(newSlides[index].type === 'video' && item.videoUrl ? { videoUrl: item.videoUrl } : {})
      };
      setContent(prev => ({ ...prev, heroSlides: newSlides }));
      if (newSlides[index].type === 'video' && !item.videoUrl) {
        alert('该作品没有视频，请手动上传视频或填写视频地址');
      }
    }
  };

  const handleGenerateSlideImage = async (index: number) => {
    const slide = content.heroSlides[index];
    // ======== 严格防御：使用 trim()，确保空格字符串也被视为空（避免白屏）========
    const title = (slide.title && slide.title.trim()) || (content.heroTitle && content.heroTitle.trim()) || '';

    if (!title) {
      alert('请先填写标题后再生成图片（可以填写轮播标题或首页主标题）');
      return;
    }

    const subtitle = (slide.label && slide.label.trim()) || (content.heroSubtitle && content.heroSubtitle.trim()) || '';

    setIsGeneratingSlide(index);
    setSlideGenMessage('正在使用 AI 生成轮播图...');
    try {
      const url = await generateHeroSlideImage(
        title,
        subtitle,
        (msg) => setSlideGenMessage(msg)
      );
      if (!url) {
        throw new Error('生成的图片地址为空');
      }
      const newSlides = [...content.heroSlides];
      newSlides[index] = { ...newSlides[index], img: url };
      setContent(prev => ({ ...prev, heroSlides: newSlides }));
      // ======== 关键修复：AI生成后自动切换到URL模式，确保能预览图片
      setSlideImageSource('url');
      setSlideGenMessage('生成成功！');
    } catch (error) {
      console.error('生成轮播图失败:', error);
      alert('生成失败，请重试或检查网络连接');
    } finally {
      setIsGeneratingSlide(null);
      setTimeout(() => setSlideGenMessage(''), 5000);
    }
  };

  const handleSubmit = async () => {
    setIsLoading(true);
    try {
      // 1. 将轮播图中的 AI 生成外链图片上传到 OSS（不保存本地）
      const newSlides = [...content.heroSlides];
      for (let i = 0; i < newSlides.length; i++) {
        const slideImg = newSlides[i].img;
        if (slideImg && (slideImg.startsWith('http://') || slideImg.startsWith('https://'))
            && !slideImg.includes('aliyuncs.com') && !slideImg.includes('myqcloud.com')) {
          try {
            console.log(`[HomeContent] 轮播图${i + 1}转存OSS:`, slideImg.substring(0, 60));
            const newUrl = await ensureImageOnOSS(slideImg);
            newSlides[i] = { ...newSlides[i], img: newUrl };
            console.log(`[HomeContent] ✅ 轮播图${i + 1}转存成功:`, newUrl.substring(0, 60));
          } catch (err) {
            console.warn(`[HomeContent] 第${i + 1}张轮播图上传失败，保留原链接:`, err);
          }
        }
      }

      // 2. 将分享缩略图中的 AI 生成外链图片上传到 OSS
      let newHeroImage = content.heroImage;
      if (newHeroImage && (newHeroImage.startsWith('http://') || newHeroImage.startsWith('https://'))
          && !newHeroImage.includes('aliyuncs.com') && !newHeroImage.includes('myqcloud.com')) {
        try {
          console.log('[HomeContent] 分享缩略图转存OSS:', newHeroImage.substring(0, 60));
          newHeroImage = await ensureImageOnOSS(newHeroImage);
          console.log('[HomeContent] ✅ 分享缩略图转存成功:', newHeroImage.substring(0, 60));
        } catch (err) {
          console.warn('[HomeContent] 分享缩略图上传失败，保留原链接:', err);
        }
      }

      const finalContent = {
        ...content,
        heroSlides: newSlides,
        heroImage: newHeroImage
      };

      setContent(finalContent);
      await saveHomeContent(finalContent);
      alert('首页内容已更新！');
    } catch (error) {
      console.error('Failed to save home content:', error);
      alert('保存失败，请重试');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="p-8">
      <header className="flex items-center justify-between mb-8">
        <div>
          <h2 className="font-headline text-2xl font-bold text-on-surface">首页内容管理</h2>
          <p className="text-on-surface-variant mt-1">管理首页展示的内容</p>
        </div>
      </header>

      <div className="max-w-3xl mx-auto space-y-8">
        <div className="bg-surface-container rounded-2xl border border-white/5 shadow-lg p-6">
          <h3 className="font-headline font-semibold text-on-surface mb-6">标题区域</h3>
          
          <div className="space-y-6">
            <div>
              <label className="block text-sm font-label text-on-surface mb-2">主标题（第一行）</label>
              <input
                type="text"
                value={content.heroTitle}
                onChange={(e) => setContent(prev => ({ ...prev, heroTitle: e.target.value }))}
                className="w-full px-4 py-3 rounded-xl bg-surface-container-low border border-white/10 text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                placeholder="开启未来的"
              />
            </div>

            <div>
              <label className="block text-sm font-label text-on-surface mb-2">渐变标题（第二行）</label>
              <input
                type="text"
                value={content.heroGradientTitle}
                onChange={(e) => setContent(prev => ({ ...prev, heroGradientTitle: e.target.value }))}
                className="w-full px-4 py-3 rounded-xl bg-surface-container-low border border-white/10 text-transparent bg-clip-text bg-gradient-to-r from-primary via-secondary to-tertiary placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                placeholder="视界 Matrix"
              />
              <p className="text-xs text-on-surface-variant/50 mt-1">
                渐变颜色：从主色到次色再到第三色
              </p>
            </div>

            <div>
              <label className="block text-sm font-label text-on-surface mb-2">副标题</label>
              <textarea
                value={content.heroSubtitle}
                onChange={(e) => setContent(prev => ({ ...prev, heroSubtitle: e.target.value }))}
                rows={3}
                className="w-full px-4 py-3 rounded-xl bg-surface-container-low border border-white/10 text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors resize-none"
                placeholder="简短描述"
              />
            </div>
          </div>
        </div>

        <div className="bg-surface-container rounded-2xl border border-white/5 shadow-lg p-6">
          <div className="flex items-center justify-between mb-6">
            <h3 className="font-headline font-semibold text-on-surface">轮播图管理</h3>
            <button
              onClick={addSlide}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary text-on-primary hover:bg-primary/90 transition-colors"
            >
              <Plus className="w-4 h-4" />
              添加轮播图
            </button>
          </div>
          
          <div className="space-y-6">
            {content.heroSlides.map((slide, index) => (
              <div key={slide.id} className="border border-white/10 rounded-xl p-4 relative">
                <button
                  onClick={() => removeSlide(index)}
                  className="absolute top-2 right-2 p-1 rounded bg-black/50 text-white hover:bg-black/70 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>

                <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-label text-on-surface mb-2">选择作品</label>
                      <p className="text-xs text-on-surface-variant/70 mb-2">选择作品可自动填充信息</p>
                      <select
                        value={slide.portfolioId || ''}
                        onChange={(e) => {
                          if (e.target.value) {
                            handleSelectPortfolioItem(index, parseInt(e.target.value));
                          } else {
                            const newSlides = [...content.heroSlides];
                            newSlides[index] = { ...newSlides[index], portfolioId: undefined };
                            setContent(prev => ({ ...prev, heroSlides: newSlides }));
                          }
                        }}
                        className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:border-primary/50 transition-colors"
                      >
                        <option value="">-- 选择作品 --</option>
                        {portfolioItems.map(item => (
                          <option key={item.id} value={item.id}>
                            {item.title}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-label text-on-surface mb-2">轮播类型</label>
                      <div className="flex gap-2">
                        <button
                          onClick={() => updateSlide(index, 'type', 'image')}
                          className={`flex items-center gap-2 px-3 py-1.5 rounded border text-xs transition-all ${
                            slide.type !== 'video'
                              ? 'bg-primary/20 border-primary/50 text-primary'
                              : 'bg-surface-container border-white/10 text-on-surface-variant'
                          }`}
                        >
                          <Image className="w-3 h-3" />
                          图片
                        </button>
                        <button
                          onClick={() => updateSlide(index, 'type', 'video')}
                          className={`flex items-center gap-2 px-3 py-1.5 rounded border text-xs transition-all ${
                            slide.type === 'video'
                              ? 'bg-primary/20 border-primary/50 text-primary'
                              : 'bg-surface-container border-white/10 text-on-surface-variant'
                          }`}
                        >
                          <Video className="w-3 h-3" />
                          视频
                        </button>
                      </div>
                      {slide.type === 'video' && (
                        <p className="text-xs text-on-surface-variant/60 mt-1">
                          视频在首页静音自动播放，播完后自动切换下一项；图片轮播保持 5 秒切换
                        </p>
                      )}
                    </div>

                    {slide.type === 'video' && (
                      <div>
                        <label className="block text-sm font-label text-on-surface mb-2">视频</label>
                        {editingSlideIndex === index ? (
                          <div className="space-y-3">
                            <div className="flex gap-2">
                              <button
                                onClick={() => setSlideVideoSource('upload')}
                                className={`flex items-center gap-2 px-3 py-1 rounded border text-xs transition-all ${
                                  slideVideoSource === 'upload'
                                    ? 'bg-primary/20 border-primary/50 text-primary'
                                    : 'bg-surface-container border-white/10 text-on-surface-variant'
                                }`}
                              >
                                <Film className="w-3 h-3" />
                                上传
                              </button>
                              <button
                                onClick={() => setSlideVideoSource('url')}
                                className={`flex items-center gap-2 px-3 py-1 rounded border text-xs transition-all ${
                                  slideVideoSource === 'url'
                                    ? 'bg-primary/20 border-primary/50 text-primary'
                                    : 'bg-surface-container border-white/10 text-on-surface-variant'
                                }`}
                              >
                                <Link className="w-3 h-3" />
                                URL
                              </button>
                            </div>

                            {slideVideoSource === 'upload' && (
                              <>
                                {slide.videoUrl ? (
                                  <div className="relative rounded-lg overflow-hidden border border-white/10 bg-black">
                                    <video
                                      src={slide.videoUrl}
                                      poster={slide.img || undefined}
                                      muted
                                      playsInline
                                      preload="metadata"
                                      className="w-full h-32 object-cover"
                                    />
                                    <button
                                      onClick={() => updateSlide(index, 'videoUrl', '')}
                                      className="absolute top-1 right-1 p-1 rounded bg-black/50 text-white hover:bg-black/70 transition-colors"
                                      title="移除视频"
                                    >
                                      <X className="w-3 h-3" />
                                    </button>
                                  </div>
                                ) : (
                                  <label className="flex flex-col items-center justify-center w-full h-32 rounded-lg border-2 border-dashed border-white/20 cursor-pointer hover:border-primary/50 transition-colors">
                                    <Film className="w-6 h-6 text-on-surface-variant mb-1" />
                                    <span className="text-xs text-on-surface-variant">上传视频</span>
                                    <span className="text-[10px] text-on-surface-variant/50 mt-1">MP4 / WebM / OGG / MOV，超码率自动云端压缩</span>
                                    <input
                                      type="file"
                                      accept="video/mp4,video/webm,video/ogg,video/quicktime"
                                      onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        e.target.value = '';
                                        if (file) handleSlideVideoUpload(file, index);
                                      }}
                                      className="hidden"
                                    />
                                  </label>
                                )}
                              </>
                            )}

                            {slideVideoSource === 'url' && (
                              <div className="space-y-3">
                                <input
                                  type="text"
                                  value={slide.videoUrl || ''}
                                  onChange={(e) => updateSlide(index, 'videoUrl', e.target.value)}
                                  className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-white/10 text-on-surface text-sm placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                                  placeholder="视频URL（mp4 等直链）"
                                />
                                {slide.videoUrl && (
                                  <div className="rounded-lg overflow-hidden border border-white/10 bg-black">
                                    <video
                                      src={slide.videoUrl}
                                      poster={slide.img || undefined}
                                      muted
                                      playsInline
                                      preload="metadata"
                                      className="w-full h-32 object-cover"
                                    />
                                  </div>
                                )}
                              </div>
                            )}

                            {videoUploadStatus.phase !== 'idle' && editingSlideIndex === index && (
                              <div className="mt-3 p-4 rounded-xl bg-surface-container border border-white/10">
                                <div className="flex items-start gap-3">
                                  {(videoUploadStatus.phase === 'checking' || videoUploadStatus.phase === 'compressing' || videoUploadStatus.phase === 'uploading') && videoUploadStatus.progress < 100 && (
                                    <Loader2 className="w-4 h-4 text-secondary animate-spin mt-0.5 flex-shrink-0" />
                                  )}
                                  {videoUploadStatus.phase === 'done' && videoUploadStatus.message.includes('失败') && (
                                    <AlertCircle className="w-4 h-4 text-red-400 mt-0.5 flex-shrink-0" />
                                  )}
                                  {videoUploadStatus.phase === 'done' && !videoUploadStatus.message.includes('失败') && (
                                    <Check className="w-4 h-4 text-green-400 mt-0.5 flex-shrink-0" />
                                  )}
                                  <div className="flex-1">
                                    <div className={`text-sm whitespace-pre-line ${videoUploadStatus.message.includes('失败') ? 'text-red-400' : 'text-on-surface-variant'}`}>
                                      {videoUploadStatus.message}
                                    </div>
                                    {videoUploadStatus.phase !== 'done' && videoUploadStatus.progress > 0 && (
                                      <div className="text-xs text-on-surface-variant/70 mt-1">
                                        进度：{videoUploadStatus.progress}%
                                      </div>
                                    )}
                                  </div>
                                </div>
                                {videoUploadStatus.phase !== 'done' && (
                                  <div className="mt-3">
                                    <div className="w-full bg-white/5 rounded-full h-3 overflow-hidden">
                                      <div
                                        className="h-full rounded-full bg-gradient-to-r from-primary to-secondary transition-all duration-300"
                                        style={{ width: `${videoUploadStatus.progress}%` }}
                                      />
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        ) : (
                          slide.videoUrl ? (
                            <div className="relative rounded-lg overflow-hidden border border-white/10 bg-black">
                              <video
                                src={slide.videoUrl}
                                poster={slide.img || undefined}
                                muted
                                playsInline
                                preload="metadata"
                                className="w-full h-32 object-cover"
                              />
                              <button
                                onClick={() => setEditingSlideIndex(index)}
                                className="absolute bottom-2 right-2 px-2 py-1 rounded bg-black/50 text-white text-xs hover:bg-black/70 transition-colors"
                              >
                                编辑
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between rounded-lg border border-dashed border-white/20 px-3 py-3">
                              <p className="text-xs text-on-surface-variant/60">尚未设置视频</p>
                              <button
                                onClick={() => setEditingSlideIndex(index)}
                                className="px-2 py-1 rounded bg-black/50 text-white text-xs hover:bg-black/70 transition-colors"
                              >
                                编辑
                              </button>
                            </div>
                          )
                        )}
                      </div>
                    )}

                    <div>
                      <label className="block text-sm font-label text-on-surface mb-2">
                        {slide.type === 'video' ? '封面图片（可选，留空自动截取视频首帧）' : '图片'}
                      </label>
                      
                      {editingSlideIndex === index ? (
                        <div className="space-y-3">
                          <div className="flex gap-2">
                            <button
                              onClick={() => setSlideImageSource('upload')}
                              className={`flex items-center gap-2 px-3 py-1 rounded border text-xs transition-all ${
                                slideImageSource === 'upload'
                                  ? 'bg-primary/20 border-primary/50 text-primary'
                                  : 'bg-surface-container border-white/10 text-on-surface-variant'
                              }`}
                            >
                              <Image className="w-3 h-3" />
                              上传
                            </button>
                            <button
                              onClick={() => setSlideImageSource('url')}
                              className={`flex items-center gap-2 px-3 py-1 rounded border text-xs transition-all ${
                                slideImageSource === 'url'
                                  ? 'bg-primary/20 border-primary/50 text-primary'
                                  : 'bg-surface-container border-white/10 text-on-surface-variant'
                              }`}
                            >
                              <Link className="w-3 h-3" />
                              URL
                            </button>
                            <button
                              onClick={() => handleGenerateSlideImage(index)}
                              disabled={isGeneratingSlide === index}
                              className="flex items-center gap-2 px-3 py-1 rounded border text-xs transition-all bg-gradient-to-r from-purple-500/20 to-pink-500/20 border-purple-500/50 text-purple-400 hover:from-purple-500/30 hover:to-pink-500/30 disabled:opacity-50"
                            >
                              {isGeneratingSlide === index ? (
                                <>
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                  生成中...
                                </>
                              ) : (
                                <>
                                  <Sparkles className="w-3 h-3" />
                                  AI生成
                                </>
                              )}
                            </button>
                          </div>

                          {isGeneratingSlide === index && slideGenMessage && (
                            <div className="mt-2 text-xs text-purple-400 flex items-center gap-2">
                              <Loader2 className="w-3 h-3 animate-spin" />
                              {slideGenMessage}
                            </div>
                          )}

                          {slideImageSource === 'upload' && (
                            <>
                              {slide.img ? (
                                <div className="relative rounded-lg overflow-hidden border border-white/10">
                                  <img src={slide.img} alt={`Slide ${index + 1}`} className="w-full h-32 object-cover" />
                                  <button
                                    onClick={() => updateSlide(index, 'img', '')}
                                    className="absolute top-1 right-1 p-1 rounded bg-black/50 text-white hover:bg-black/70 transition-colors"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              ) : (
                                <label className="flex flex-col items-center justify-center w-full h-32 rounded-lg border-2 border-dashed border-white/20 cursor-pointer hover:border-primary/50 transition-colors">
                                  <FileImage className="w-6 h-6 text-on-surface-variant mb-1" />
                                  <span className="text-xs text-on-surface-variant">上传图片</span>
                                  <input
                                    type="file"
                                    accept="image/jpeg,image/png,image/webp"
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      if (file) handleImageUpload(file, index);
                                    }}
                                    className="hidden"
                                  />
                                </label>
                              )}
                              
                              {imageUploadStatus.phase !== 'idle' && editingSlideIndex === index && (
                                <div className="mt-3 p-4 rounded-xl bg-surface-container border border-white/10">
                                  <div className="flex items-start gap-3">
                                    {imageUploadStatus.phase === 'uploading' && imageUploadStatus.progress < 100 && (
                                      <Loader2 className="w-4 h-4 text-secondary animate-spin mt-0.5 flex-shrink-0" />
                                    )}
                                    {imageUploadStatus.phase === 'done' && imageUploadStatus.message.includes('失败') && (
                                      <AlertCircle className="w-4 h-4 text-red-400 mt-0.5 flex-shrink-0" />
                                    )}
                                    {imageUploadStatus.phase === 'done' && !imageUploadStatus.message.includes('失败') && (
                                      <Check className="w-4 h-4 text-green-400 mt-0.5 flex-shrink-0" />
                                    )}
                                    <div className="flex-1">
                                      <div className={`text-sm whitespace-pre-line ${imageUploadStatus.message.includes('失败') ? 'text-red-400' : 'text-on-surface-variant'}`}>
                                        {imageUploadStatus.message}
                                      </div>
                                      {imageUploadStatus.phase !== 'done' && imageUploadStatus.progress > 0 && (
                                        <div className="text-xs text-on-surface-variant/70 mt-1">
                                          进度：{imageUploadStatus.progress}%
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                  {imageUploadStatus.phase !== 'done' && (
                                    <div className="mt-3">
                                      <div className="w-full bg-white/5 rounded-full h-3 overflow-hidden">
                                        <div 
                                          className="h-full rounded-full bg-gradient-to-r from-primary to-secondary transition-all duration-300"
                                          style={{ width: `${imageUploadStatus.progress}%` }}
                                        />
                                      </div>
                                    </div>
                                  )}
                                </div>
                              )}
                            </>
                          )}

                          {slideImageSource === 'url' && (
                            <div className="space-y-3">
                              <input
                                type="text"
                                value={slide.img}
                                onChange={(e) => updateSlide(index, 'img', e.target.value)}
                                className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-white/10 text-on-surface text-sm placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                                placeholder="图片URL"
                              />
                              {slide.img && (
                                <div className="rounded-lg overflow-hidden border border-white/10">
                                  <img
                                    src={slide.img}
                                    alt={`Slide ${index + 1}`}
                                    className="w-full h-32 object-cover"
                                    onError={(e) => {
                                      (e.target as HTMLImageElement).style.display = 'none';
                                    }}
                                  />
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      ) : (
                        slide.type !== 'video' && slide.img && (
                          <div className="relative rounded-lg overflow-hidden border border-white/10">
                            <img src={slide.img} alt={`Slide ${index + 1}`} className="w-full h-32 object-cover" />
                            <button
                              onClick={() => setEditingSlideIndex(index)}
                              className="absolute bottom-2 right-2 px-2 py-1 rounded bg-black/50 text-white text-xs hover:bg-black/70 transition-colors"
                            >
                              编辑
                            </button>
                          </div>
                        )
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-label text-on-surface mb-2">标签</label>
                        <input
                          type="text"
                          value={slide.label}
                          onChange={(e) => updateSlide(index, 'label', e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-white/10 text-on-surface text-sm placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                          placeholder="Neural Stream"
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-label text-on-surface mb-2">标题</label>
                        <input
                          type="text"
                          value={slide.title}
                          onChange={(e) => updateSlide(index, 'title', e.target.value)}
                          className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-white/10 text-on-surface text-sm placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                          placeholder="Ethereal Segment 01"
                        />
                      </div>
                    </div>
                  </div>
              </div>
            ))}

            {content.heroSlides.length === 0 && (
              <div className="text-center py-8 text-on-surface-variant">
                <p>暂无轮播图，请点击"添加轮播图"按钮添加</p>
              </div>
            )}
          </div>
        </div>

        <div className="bg-surface-container rounded-2xl border border-white/5 shadow-lg p-6">
          <h3 className="font-headline font-semibold text-on-surface mb-6">默认微信分享卡片</h3>
          
          <div className="space-y-4 mb-6">
            <div>
              <label className="block text-sm font-label text-on-surface mb-2">分享标题</label>
              <input
                type="text"
                value={content.shareTitle}
                onChange={(e) => setContent(prev => ({ ...prev, shareTitle: e.target.value }))}
                className="w-full px-4 py-3 rounded-xl bg-surface-container-low border border-white/10 text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                placeholder="分享时显示的标题"
              />
            </div>
            <div>
              <label className="block text-sm font-label text-on-surface mb-2">分享描述</label>
              <textarea
                value={content.shareDescription}
                onChange={(e) => setContent(prev => ({ ...prev, shareDescription: e.target.value }))}
                rows={2}
                className="w-full px-4 py-3 rounded-xl bg-surface-container-low border border-white/10 text-on-surface placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors resize-none"
                placeholder="分享时显示的描述"
              />
            </div>
          </div>

          <div className="space-y-4 pt-6 border-t border-white/10">
            <h4 className="font-headline text-on-surface text-sm">分享缩略图</h4>
            <div>
              <div className="space-y-3">
                <div className="flex gap-2">
                  <button
                    onClick={() => setHeroImageSource('upload')}
                    className={`flex items-center gap-2 px-3 py-1 rounded border text-xs transition-all ${
                      heroImageSource === 'upload'
                        ? 'bg-primary/20 border-primary/50 text-primary'
                        : 'bg-surface-container border-white/10 text-on-surface-variant'
                    }`}
                  >
                    <Image className="w-3 h-3" />
                    上传
                  </button>
                  <button
                    onClick={() => setHeroImageSource('url')}
                    className={`flex items-center gap-2 px-3 py-1 rounded border text-xs transition-all ${
                      heroImageSource === 'url'
                        ? 'bg-primary/20 border-primary/50 text-primary'
                        : 'bg-surface-container border-white/10 text-on-surface-variant'
                    }`}
                  >
                    <Link className="w-3 h-3" />
                    URL
                  </button>
                </div>

                {heroImageSource === 'upload' && (
                  <>
                    {content.heroImage ? (
                      <div className="relative rounded-lg overflow-hidden border border-white/10">
                        <img src={content.heroImage} alt="分享缩略图" className="w-full h-32 object-cover" />
                        <button
                          onClick={() => setContent(prev => ({ ...prev, heroImage: '' }))}
                          className="absolute top-1 right-1 p-1 rounded bg-black/50 text-white hover:bg-black/70 transition-colors"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <label className="flex flex-col items-center justify-center w-full h-32 rounded-lg border-2 border-dashed border-white/20 cursor-pointer hover:border-primary/50 transition-colors">
                        <FileImage className="w-6 h-6 text-on-surface-variant mb-1" />
                        <span className="text-xs text-on-surface-variant">上传分享缩略图</span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file) handleImageUpload(file, undefined, true);
                          }}
                          className="hidden"
                        />
                      </label>
                    )}
                    
                    {heroImageUploadStatus.phase !== 'idle' && (
                      <div className="mt-3 p-4 rounded-xl bg-surface-container border border-white/10">
                        <div className="flex items-start gap-3">
                          {heroImageUploadStatus.phase === 'uploading' && heroImageUploadStatus.progress < 100 && (
                            <Loader2 className="w-4 h-4 text-secondary animate-spin mt-0.5 flex-shrink-0" />
                          )}
                          {heroImageUploadStatus.phase === 'done' && heroImageUploadStatus.message.includes('失败') && (
                            <AlertCircle className="w-4 h-4 text-red-400 mt-0.5 flex-shrink-0" />
                          )}
                          {heroImageUploadStatus.phase === 'done' && !heroImageUploadStatus.message.includes('失败') && (
                            <Check className="w-4 h-4 text-green-400 mt-0.5 flex-shrink-0" />
                          )}
                          <div className="flex-1">
                            <div className={`text-sm whitespace-pre-line ${heroImageUploadStatus.message.includes('失败') ? 'text-red-400' : 'text-on-surface-variant'}`}>
                              {heroImageUploadStatus.message}
                            </div>
                            {heroImageUploadStatus.phase !== 'done' && heroImageUploadStatus.progress > 0 && (
                              <div className="text-xs text-on-surface-variant/70 mt-1">
                                进度：{heroImageUploadStatus.progress}%
                              </div>
                            )}
                          </div>
                        </div>
                        {heroImageUploadStatus.phase !== 'done' && (
                          <div className="mt-3">
                            <div className="w-full bg-white/5 rounded-full h-3 overflow-hidden">
                              <div 
                                className="h-full rounded-full bg-gradient-to-r from-primary to-secondary transition-all duration-300"
                                style={{ width: `${heroImageUploadStatus.progress}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}

                {heroImageSource === 'url' && (
                  <div className="space-y-3">
                    <input
                      type="text"
                      value={content.heroImage}
                      onChange={(e) => setContent(prev => ({ ...prev, heroImage: e.target.value }))}
                      className="w-full px-3 py-2 rounded-lg bg-surface-container-low border border-white/10 text-on-surface text-sm placeholder:text-on-surface-variant/50 focus:outline-none focus:border-primary/50 transition-colors"
                      placeholder="图片URL"
                    />
                    {content.heroImage && (
                      <div className="rounded-lg overflow-hidden border border-white/10">
                        <img
                          src={content.heroImage}
                          alt="分享缩略图预览"
                          className="w-full h-32 object-cover"
                          onError={(e) => {
                            (e.target as HTMLImageElement).style.display = 'none';
                          }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <button
          onClick={handleSubmit}
          disabled={isLoading}
          className="w-full flex items-center justify-center gap-2 px-6 py-4 rounded-xl bg-primary text-on-primary hover:bg-primary/90 transition-colors disabled:opacity-50"
        >
          {isLoading ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" />
              保存中...
            </>
          ) : (
            <>
              <Save className="w-5 h-5" />
              保存更改
            </>
          )}
        </button>
      </div>
    </div>
  );
}
