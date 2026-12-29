// Orders picked on the Orders screen, handed to the Download labels screen (kept in memory only).
let selected: number[] = [];
export const setSelection = (ids: number[]) => {
  selected = [...ids];
};
export const getSelection = () => selected;

// The same for the Post Office Excel screen (PREPAID + COD together).
let forPost: number[] = [];
export const setPostSelection = (ids: number[]) => {
  forPost = [...ids];
};
export const getPostSelection = () => forPost;
