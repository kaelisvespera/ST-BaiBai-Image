import { ref } from 'vue';

/** 文件由图库之外的入口写入或删除后，通知图库丢弃旧的目录列表。 */
export const galleryFileRevision = ref(0);
